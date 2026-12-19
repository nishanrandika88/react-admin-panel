-- Upgrade step 2: recipes (what one sellable item is made of), ready-to-press transfer stock by design,
-- stock reservations and availability, and product-based order lines.
-- Additive: legacy (attribute-based) order lines, their prices and their stock behaviour are unchanged.
--
-- How a product-based order line works: the customer picks a sellable variant (design + colour + size). The ACTIVE
-- recipe for that product says which blank garment (GSM + fabric), which print transfer and which packing it uses.
-- The line stores those choices in the same columns legacy lines use, so the existing price tables, margin and
-- packing rules keep working, and it keeps a snapshot of the recipe version, SKU and product name.
-- Stock for such lines is RESERVED when the order is saved and CONSUMED once, when the order is dispatched
-- (interim rule; the production step moves consumption to "pressed"). Shortages never block an order: available
-- goes negative and the screens warn.

-- ================================================================ ready-to-press transfers, by design
-- A transfer is a print piece already made for one design at one print size. Append-only, like stock_movements.
create table public.transfer_movements (
  id            uuid primary key default gen_random_uuid(),
  design_id     uuid not null references public.designs (id),
  print_size_id uuid not null references public.print_sizes (id),
  movement_type text not null check (movement_type in ('receipt', 'adjustment')),
  moved_on      date not null default current_date,
  quantity      int  not null check (quantity <> 0 and abs(quantity) <= 1000000),
  supplier_id   uuid references public.suppliers (id),
  unit_cost_minor bigint check (unit_cost_minor between 0 and 10000000000),
  reason        text check (char_length(reason) <= 300),
  note          text check (char_length(note) <= 300),
  stock_key     text generated always as ('transfer:' || design_id::text || ':' || print_size_id::text) stored,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  constraint transfer_receipt_rule check (movement_type <> 'receipt' or quantity > 0),
  constraint transfer_adjust_rule check (movement_type <> 'adjustment' or (supplier_id is null and char_length(btrim(coalesce(reason, ''))) > 0))
);
create index transfer_movements_key_idx on public.transfer_movements (stock_key);
create index transfer_movements_design_idx on public.transfer_movements (design_id);

create function public.transfer_movements_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_today date; v_type uuid; v_design_type uuid;
begin
  new.created_by := auth.uid(); new.created_at := now();
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  if new.moved_on > v_today then raise exception 'The date cannot be in the future.' using errcode = '23514', hint = 'user'; end if;
  perform public._assert_active('designs', new.design_id, 'design');
  perform public._assert_active('print_sizes', new.print_size_id, 'print size');
  if new.supplier_id is not null then perform public._assert_active('suppliers', new.supplier_id, 'supplier'); end if;
  select print_type_id into v_type from public.print_sizes where id = new.print_size_id;
  select print_type_id into v_design_type from public.designs where id = new.design_id;
  if v_design_type is not null and v_type <> v_design_type then
    raise exception 'That print size belongs to a different print technique than this design uses.' using errcode = '23514', hint = 'user';
  end if;
  return new;
end $$;
create trigger transfer_movements_bi before insert on public.transfer_movements for each row execute function public.transfer_movements_before_insert();
create trigger transfer_movements_audit after insert on public.transfer_movements for each row execute function public.audit_row();
alter table public.transfer_movements enable row level security;
alter table public.transfer_movements force row level security;
revoke all on public.transfer_movements from anon, authenticated;
grant all on public.transfer_movements to service_role;
grant select on public.transfer_movements to authenticated;
grant insert (design_id, print_size_id, movement_type, moved_on, quantity, supplier_id, unit_cost_minor, reason, note) on public.transfer_movements to authenticated;
create policy transfer_movements_select on public.transfer_movements for select to authenticated using (public.is_active_user());
create policy transfer_movements_insert on public.transfer_movements for insert to authenticated
  with check (public.is_active_user() and (movement_type = 'receipt' or public.is_admin()));

-- ================================================================ recipes
-- One recipe per sellable PRODUCT (design on a garment type and audience). Colour and size come from the variant
-- being ordered, so one recipe serves every colour and size. Versions are immutable once active.
create table public.recipes (
  id                  uuid primary key default gen_random_uuid(),
  sellable_product_id uuid not null references public.sellable_products (id),
  version             int  not null,
  status              text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  note                text check (char_length(note) <= 300),
  activated_at        timestamptz,
  created_by          uuid references public.profiles (id) default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (sellable_product_id, version),
  check ((status = 'draft') = (activated_at is null))
);
create unique index recipes_one_active_uq on public.recipes (sellable_product_id) where status = 'active';

create table public.recipe_lines (
  id              uuid primary key default gen_random_uuid(),
  recipe_id       uuid not null references public.recipes (id),
  input_kind      text not null check (input_kind in ('blank', 'transfer', 'packing')),
  gsm_id          uuid references public.gsm_options (id),
  fabric_id       uuid references public.fabrics (id),
  print_size_id   uuid references public.print_sizes (id),
  packing_item_id uuid references public.packing_items (id),
  quantity        int  not null check (quantity between 1 and 1000),
  basis           text not null default 'per_item' check (basis in ('per_item', 'per_order', 'per_shipment')),
  sort_order      int  not null default 0,
  created_at      timestamptz not null default now(),
  check (
    (input_kind = 'blank' and gsm_id is not null and fabric_id is not null and print_size_id is null and packing_item_id is null and basis = 'per_item')
    or (input_kind = 'transfer' and print_size_id is not null and gsm_id is null and fabric_id is null and packing_item_id is null and basis = 'per_item')
    or (input_kind = 'packing' and packing_item_id is not null and gsm_id is null and fabric_id is null and print_size_id is null))
);
create index recipe_lines_recipe_idx on public.recipe_lines (recipe_id);

create function public.recipes_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    select coalesce(max(version), 0) + 1 into new.version from public.recipes where sellable_product_id = new.sellable_product_id;
    new.status := 'draft'; new.activated_at := null; new.created_by := auth.uid();
    perform public._assert_active('sellable_products', new.sellable_product_id, 'product');
  else
    if new.sellable_product_id <> old.sellable_product_id or new.version <> old.version then
      raise exception 'A recipe''s product and version cannot change.' using errcode = '23514', hint = 'user';
    end if;
    if new.note is distinct from old.note and old.status <> 'draft' then
      raise exception 'Only a draft recipe can be edited. Make a new version instead.' using errcode = '23514', hint = 'user';
    end if;
  end if;
  return new;
end $$;
create trigger recipes_b_write before insert or update on public.recipes for each row execute function public.recipes_before_write();
create trigger recipes_updated_at before update on public.recipes for each row execute function public.set_updated_at();
create trigger recipes_audit after insert or update on public.recipes for each row execute function public.audit_row();

alter table public.recipes enable row level security;
alter table public.recipes force row level security;
alter table public.recipe_lines enable row level security;
alter table public.recipe_lines force row level security;
revoke all on public.recipes, public.recipe_lines from anon, authenticated;
grant all on public.recipes, public.recipe_lines to service_role;
grant select on public.recipes, public.recipe_lines to authenticated;
grant insert (sellable_product_id, note) on public.recipes to authenticated;
grant update (note) on public.recipes to authenticated;               -- status changes only through activate_recipe()
create policy recipes_select on public.recipes for select to authenticated using (public.is_active_user());
create policy recipes_insert on public.recipes for insert to authenticated with check (public.is_admin());
create policy recipes_update on public.recipes for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy recipe_lines_select on public.recipe_lines for select to authenticated using (public.is_active_user());
-- recipe lines have no client write access at all: save_recipe_lines() replaces a draft's lines in one transaction

create function public.save_recipe_lines(p_recipe uuid, p_lines jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.recipes; l jsonb; v_kind text; v_basis text; v_qty int; v_blank int := 0; v_transfer int := 0; v_seen uuid[] := '{}'; v_pi record; v_n int := 0;
        v_design_type uuid; v_size_type uuid;
begin
  if not public.is_admin() then raise exception 'Only an administrator can change recipes.' using errcode = '42501', hint = 'user'; end if;
  select * into r from public.recipes where id = p_recipe for update;
  if not found then raise exception 'That recipe does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'draft' then raise exception 'Only a draft recipe can be edited. Make a new version instead.' using errcode = '23514', hint = 'user'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'Lines must be a list.' using errcode = '22023'; end if;
  select d.print_type_id into v_design_type from public.sellable_products sp join public.designs d on d.id = sp.design_id where sp.id = r.sellable_product_id;
  delete from public.recipe_lines where recipe_id = p_recipe;
  for l in select * from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1;
    v_kind := l ->> 'input_kind'; v_basis := coalesce(nullif(l ->> 'basis', ''), 'per_item'); v_qty := (l ->> 'quantity')::int;
    if v_kind not in ('blank', 'transfer', 'packing') then raise exception 'Line %: choose what kind of input this is.', v_n using errcode = '23514', hint = 'user'; end if;
    if v_qty is null or v_qty < 1 or v_qty > 1000 then raise exception 'Line %: quantity must be a whole number from 1 to 1000.', v_n using errcode = '23514', hint = 'user'; end if;
    if v_kind = 'blank' then
      v_blank := v_blank + 1;
      perform public._assert_active('gsm_options', (l ->> 'gsm_id')::uuid, 'GSM');
      perform public._assert_active('fabrics', (l ->> 'fabric_id')::uuid, 'fabric');
      insert into public.recipe_lines (recipe_id, input_kind, gsm_id, fabric_id, quantity, basis, sort_order)
      values (p_recipe, 'blank', (l ->> 'gsm_id')::uuid, (l ->> 'fabric_id')::uuid, v_qty, 'per_item', v_n);
    elsif v_kind = 'transfer' then
      v_transfer := v_transfer + 1;
      perform public._assert_active('print_sizes', (l ->> 'print_size_id')::uuid, 'print size');
      select print_type_id into v_size_type from public.print_sizes where id = (l ->> 'print_size_id')::uuid;
      if v_design_type is null then raise exception 'Choose this design''s print technique first (Products page).' using errcode = '23514', hint = 'user'; end if;
      if v_size_type <> v_design_type then raise exception 'That print size belongs to a different print technique than this design uses.' using errcode = '23514', hint = 'user'; end if;
      insert into public.recipe_lines (recipe_id, input_kind, print_size_id, quantity, basis, sort_order)
      values (p_recipe, 'transfer', (l ->> 'print_size_id')::uuid, v_qty, 'per_item', v_n);
    else
      perform public._assert_active('packing_items', (l ->> 'packing_item_id')::uuid, 'packing item');
      select id, name, per_order into v_pi from public.packing_items where id = (l ->> 'packing_item_id')::uuid;
      if v_pi.id = any (v_seen) then raise exception 'Each packing item can be listed once.' using errcode = '23514', hint = 'user'; end if;
      v_seen := v_seen || v_pi.id;
      if v_basis not in ('per_item', 'per_order', 'per_shipment') then raise exception 'Line %: choose per item, per order or per shipment.', v_n using errcode = '23514', hint = 'user'; end if;
      if (v_basis = 'per_item') = v_pi.per_order then
        raise exception '"%" is set up as % in Reference data, so it must be used %.', v_pi.name, case when v_pi.per_order then 'once per order' else 'per item' end,
          case when v_pi.per_order then 'per order or per shipment' else 'per item' end using errcode = '23514', hint = 'user';
      end if;
      insert into public.recipe_lines (recipe_id, input_kind, packing_item_id, quantity, basis, sort_order)
      values (p_recipe, 'packing', v_pi.id, v_qty, v_basis, v_n);
    end if;
  end loop;
  if v_blank > 1 or v_transfer > 1 then raise exception 'A recipe has one blank garment line and at most one print transfer line.' using errcode = '23514', hint = 'user'; end if;
  update public.recipes set updated_at = now() where id = p_recipe;
end $$;

-- Make a draft the live recipe. The previous live version is retired (kept for the orders that used it).
create function public.activate_recipe(p_recipe uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.recipes;
begin
  if not public.is_admin() then raise exception 'Only an administrator can publish a recipe.' using errcode = '42501', hint = 'user'; end if;
  select * into r from public.recipes where id = p_recipe for update;
  if not found then raise exception 'That recipe does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'draft' then raise exception 'Only a draft recipe can be published.' using errcode = '23514', hint = 'user'; end if;
  if not exists (select 1 from public.recipe_lines where recipe_id = p_recipe and input_kind = 'blank') then
    raise exception 'Add the blank garment (GSM and fabric) before publishing.' using errcode = '23514', hint = 'user';
  end if;
  perform set_config('app.actor_id', auth.uid()::text, true);
  update public.recipes set status = 'retired' where sellable_product_id = r.sellable_product_id and status = 'active';
  update public.recipes set status = 'active', activated_at = now() where id = p_recipe;
end $$;

-- ================================================================ product-based order lines
alter table public.order_items
  add column sellable_variant_id   uuid references public.sellable_variants (id),
  add column recipe_id             uuid references public.recipes (id),
  add column sku_snapshot          text,
  add column product_name_snapshot text;
create index order_items_sellable_variant_idx on public.order_items (sellable_variant_id) where sellable_variant_id is not null;
create index order_items_recipe_idx on public.order_items (recipe_id) where recipe_id is not null;
grant insert (sellable_variant_id) on public.order_items to authenticated;
-- order_items_shape (legacy OR catalog attributes) still holds: a product-based line is a catalog line

create function public.order_items_variant_fill() returns trigger
language plpgsql security definer set search_path = '' as $$
declare sv record; v_recipe uuid; b record; t record; v_none uuid; v_type uuid; v_pack jsonb;
begin
  if tg_op = 'UPDATE' then
    if new.sellable_variant_id is distinct from old.sellable_variant_id then
      raise exception 'A line''s product cannot change. Cancel the line and add a new one.' using errcode = '23514', hint = 'user';
    end if;
    if old.sellable_variant_id is not null and (
         (new.product_id, new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.print_type_id, new.print_size_id, new.recipe_id, new.sku_snapshot, new.product_name_snapshot)
         is distinct from
         (old.product_id, old.variant_id, old.color_id, old.gsm_id, old.fabric_id, old.size_id, old.print_type_id, old.print_size_id, old.recipe_id, old.sku_snapshot, old.product_name_snapshot)
         or public._packing_key(new.packing) <> public._packing_key(old.packing)) then
      raise exception 'A product line''s garment, print and packing come from its recipe and cannot be edited. Cancel the line and add a new one.' using errcode = '23514', hint = 'user';
    end if;
    return new;
  end if;
  if new.sellable_variant_id is null then return new; end if;

  select v.sku, v.color_id, v.size_id, v.archived_at as v_off, sp.id as sp_id, sp.variant_id, sp.name, sp.design_id, sp.archived_at as sp_off,
         d.code as design_code, d.print_type_id, d.archived_at as d_off, pv.product_id
    into sv
    from public.sellable_variants v join public.sellable_products sp on sp.id = v.sellable_product_id
         join public.designs d on d.id = sp.design_id join public.product_variants pv on pv.id = sp.variant_id
   where v.id = new.sellable_variant_id;
  if not found then raise exception 'That product does not exist.' using errcode = '23503', hint = 'user'; end if;
  if sv.v_off is not null or sv.sp_off is not null or sv.d_off is not null then raise exception 'That product is deactivated. Choose another.' using errcode = '23514', hint = 'user'; end if;

  select id into v_recipe from public.recipes where sellable_product_id = sv.sp_id and status = 'active';
  if v_recipe is null then
    raise exception 'No recipe is published for "%". An admin must add and publish its recipe before it can be ordered.', sv.name using errcode = '23514', hint = 'user';
  end if;
  select gsm_id, fabric_id into b from public.recipe_lines where recipe_id = v_recipe and input_kind = 'blank';
  select print_size_id into t from public.recipe_lines where recipe_id = v_recipe and input_kind = 'transfer';
  if t.print_size_id is not null then
    if sv.print_type_id is null then raise exception 'Choose the print technique of this design first (Products page).' using errcode = '23514', hint = 'user'; end if;
    v_type := sv.print_type_id;
  else
    select id into v_none from public.print_types where is_none and archived_at is null limit 1;
    if v_none is null then raise exception 'The "No print" type is missing from Reference data.' using errcode = '23514', hint = 'user'; end if;
    v_type := v_none;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('packing_item_id', packing_item_id, 'quantity', quantity) order by sort_order), '[]'::jsonb) into v_pack
    from public.recipe_lines where recipe_id = v_recipe and input_kind = 'packing' and basis = 'per_item';

  new.product_id := sv.product_id; new.variant_id := sv.variant_id; new.color_id := sv.color_id; new.size_id := sv.size_id;
  new.gsm_id := b.gsm_id; new.fabric_id := b.fabric_id; new.print_type_id := v_type; new.print_size_id := t.print_size_id;
  if t.print_size_id is null then new.print_location_id := null; end if;
  new.packing := v_pack; new.recipe_id := v_recipe; new.sku_snapshot := sv.sku; new.product_name_snapshot := sv.name;
  new.design_option := left(sv.name, 120); new.design_id := sv.design_code; new.design_source := 'in_store';
  new.style_id := null; new.audience := null; new.size_label := null;
  return new;
end $$;
-- 'a0' sorts before the other order_items triggers, so the attribute columns are filled before they are checked and priced
create trigger order_items_a0_variant before insert or update on public.order_items for each row execute function public.order_items_variant_fill();

-- Legacy-only stock accounting: product-based lines are counted through reservations instead (no double counting).
create or replace view public.stock_levels with (security_invoker = true) as
with src as (
  select stock_key, kind, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, print_type_id, print_size_id, packing_item_id,
         case when movement_type = 'receipt' then quantity else 0 end::bigint as received,
         case when movement_type = 'adjustment' then quantity else 0 end::bigint as adjusted, 0::bigint as used
    from public.stock_movements
  union all
  select public.stock_key('blank', variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null), 'blank', product_id, variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null,
         0, 0, 1
    from public.order_items where status <> 'cancelled' and variant_id is not null and sellable_variant_id is null
  union all
  select public.stock_key('print', null, null, null, null, null, i.print_type_id, i.print_size_id, null), 'print', null, null, null, null, null, null, i.print_type_id, i.print_size_id, null,
         0, 0, 1
    from public.order_items i join public.print_types t on t.id = i.print_type_id
   where i.status <> 'cancelled' and i.sellable_variant_id is null and not t.is_none and i.print_size_id is not null
  union all
  select public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid), 'packing', null, null, null, null, null, null, null, null,
         (l ->> 'packing_item_id')::uuid, 0, 0, (l ->> 'quantity')::bigint
    from public.order_items i, jsonb_array_elements(i.packing) l where i.status <> 'cancelled' and i.sellable_variant_id is null
  union all
  select public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid), 'packing', null, null, null, null, null, null, null, null,
         (l ->> 'packing_item_id')::uuid, 0, 0, (l ->> 'quantity')::bigint
    from public.orders o, jsonb_array_elements(o.extra_packing) l where o.status <> 'cancelled'
)
select stock_key, (array_agg(kind))[1] as kind, (array_agg(product_id))[1] as product_id, (array_agg(variant_id))[1] as variant_id, (array_agg(color_id))[1] as color_id,
       (array_agg(gsm_id))[1] as gsm_id, (array_agg(fabric_id))[1] as fabric_id, (array_agg(size_id))[1] as size_id,
       (array_agg(print_type_id))[1] as print_type_id, (array_agg(print_size_id))[1] as print_size_id, (array_agg(packing_item_id))[1] as packing_item_id,
       sum(received) as received, sum(adjusted) as adjusted, sum(used) as used, sum(received) + sum(adjusted) - sum(used) as on_hand
  from src group by stock_key;

-- ================================================================ reservations
create table public.stock_reservations (
  id             uuid primary key default gen_random_uuid(),
  order_id       uuid not null references public.orders (id),
  order_item_id  uuid references public.order_items (id),           -- null = once per order (per-order / per-shipment inputs)
  recipe_line_id uuid references public.recipe_lines (id),
  kind           text not null check (kind in ('blank', 'transfer', 'packing')),
  stock_key      text not null,
  scope          text not null,                                      -- one reservation per item+input, or per order+input
  quantity       int  not null check (quantity between 1 and 1000000),
  status         text not null default 'reserved' check (status in ('reserved', 'consumed', 'released')),
  resolved_at    timestamptz,
  resolved_by    uuid references public.profiles (id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check ((status = 'reserved') = (resolved_at is null))
);
create unique index stock_reservations_live_uq on public.stock_reservations (order_id, scope) where status = 'reserved';
create index stock_reservations_key_idx on public.stock_reservations (stock_key) where status in ('reserved', 'consumed');
create index stock_reservations_order_idx on public.stock_reservations (order_id);
create index stock_reservations_item_idx on public.stock_reservations (order_item_id) where order_item_id is not null;

-- A reservation is consumed or released exactly once: after that it never changes.
create function public.stock_reservations_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status <> 'reserved' then raise exception 'This reservation is already % and cannot change.', old.status using errcode = '23514', hint = 'user'; end if;
  if (new.order_id, new.order_item_id, new.stock_key, new.scope, new.kind) is distinct from (old.order_id, old.order_item_id, old.stock_key, old.scope, old.kind) then
    raise exception 'A reservation''s order and stock line cannot change.' using errcode = '23514', hint = 'user';
  end if;
  if new.status <> 'reserved' then new.resolved_at := now(); new.resolved_by := auth.uid(); end if;
  return new;
end $$;
create trigger stock_reservations_b_guard before update on public.stock_reservations for each row execute function public.stock_reservations_guard();
create trigger stock_reservations_updated_at before update on public.stock_reservations for each row execute function public.set_updated_at();
create trigger stock_reservations_audit after insert or update on public.stock_reservations for each row execute function public.audit_row();
alter table public.stock_reservations enable row level security;
alter table public.stock_reservations force row level security;
revoke all on public.stock_reservations from anon, authenticated;
grant all on public.stock_reservations to service_role;
grant select on public.stock_reservations to authenticated;
create policy stock_reservations_select on public.stock_reservations for select to authenticated using (public.is_active_user());
-- no client writes: only the functions and triggers below change reservations

-- What an order needs, from the recipe each active line was saved with.
create function public._desired_reservations(p_order uuid)
returns table (order_item_id uuid, recipe_line_id uuid, kind text, stock_key text, scope text, quantity int)
language sql stable security definer set search_path = '' as $$
  with need as (
    select i.id as item_id, rl.id as line_id, rl.input_kind, rl.basis, rl.quantity,
           case rl.input_kind
             when 'blank' then public.stock_key('blank', i.variant_id, i.color_id, rl.gsm_id, rl.fabric_id, i.size_id, null, null, null)
             when 'transfer' then 'transfer:' || sp.design_id::text || ':' || rl.print_size_id::text
             else public.stock_key('packing', null, null, null, null, null, null, null, rl.packing_item_id) end as skey
      from public.order_items i
      join public.orders o on o.id = i.order_id
      join public.sellable_variants sv on sv.id = i.sellable_variant_id
      join public.sellable_products sp on sp.id = sv.sellable_product_id
      join public.recipe_lines rl on rl.recipe_id = i.recipe_id
     where i.order_id = p_order and i.status <> 'cancelled' and o.status <> 'cancelled'
  )
  select item_id, line_id, input_kind, skey, item_id::text || ':' || skey, quantity from need where basis = 'per_item'
  union all
  -- per-order and per-shipment inputs are reserved once for the whole order, whatever the number of lines
  select null::uuid, null::uuid, input_kind, skey, 'order:' || skey, max(quantity) from need where basis <> 'per_item' group by input_kind, skey
$$;
revoke all on function public._desired_reservations(uuid) from public, anon, authenticated;

-- Bring the order's live reservations in line with its lines (idempotent). Quantity changes update in place;
-- inputs no longer needed are released; new ones are reserved. Consumed reservations are never touched.
create function public.sync_order_reservations(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  update public.stock_reservations r set status = 'released'
   where r.order_id = p_order and r.status = 'reserved'
     and not exists (select 1 from public._desired_reservations(p_order) d where d.scope = r.scope);
  update public.stock_reservations r set quantity = d.quantity
    from public._desired_reservations(p_order) d
   where r.order_id = p_order and r.status = 'reserved' and r.scope = d.scope and r.quantity <> d.quantity;
  insert into public.stock_reservations (order_id, order_item_id, recipe_line_id, kind, stock_key, scope, quantity)
  select p_order, d.order_item_id, d.recipe_line_id, d.kind, d.stock_key, d.scope, d.quantity
    from public._desired_reservations(p_order) d
   where not exists (select 1 from public.stock_reservations r where r.order_id = p_order and r.scope = d.scope and r.status = 'reserved');
end $$;
revoke all on function public.sync_order_reservations(uuid) from public, anon;
grant execute on function public.sync_order_reservations(uuid) to authenticated, service_role;

-- Cancelling a line or an order gives its reservations back (once). Dispatching uses them up (once).
create function public.reservations_on_item() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.stock_reservations set status = 'released' where order_item_id = new.id and status = 'reserved';
  return null;
end $$;
create trigger order_items_reservations after update of status on public.order_items
  for each row when (new.status = 'cancelled' and old.status <> 'cancelled') execute function public.reservations_on_item();

create function public.reservations_on_order() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'cancelled' then
    update public.stock_reservations set status = 'released' where order_id = new.id and status = 'reserved';
  elsif new.status = 'dispatched' then
    update public.stock_reservations set status = 'consumed' where order_id = new.id and status = 'reserved';
  end if;
  return null;
end $$;
create trigger orders_reservations after update of status on public.orders
  for each row when (new.status in ('cancelled', 'dispatched') and old.status is distinct from new.status) execute function public.reservations_on_order();

-- ================================================================ availability
-- on hand = received + adjusted - legacy order use - consumed reservations; available = on hand - reserved.
-- Inbound (purchase orders) and on hold (returns awaiting inspection) are 0 until those steps exist.
create view public.stock_availability with (security_invoker = true) as
with base as (
  select stock_key, kind, on_hand from public.stock_levels
  union all
  select stock_key, 'transfer', sum(quantity) from public.transfer_movements group by stock_key
), res as (
  select stock_key, (array_agg(kind))[1] as kind,
         coalesce(sum(quantity) filter (where status = 'reserved'), 0) as reserved,
         coalesce(sum(quantity) filter (where status = 'consumed'), 0) as consumed
    from public.stock_reservations group by stock_key
)
select coalesce(b.stock_key, r.stock_key) as stock_key, coalesce(b.kind, r.kind) as kind,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0))::bigint as on_hand,
       coalesce(r.reserved, 0)::bigint as reserved,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0) - coalesce(r.reserved, 0))::bigint as available,
       0::bigint as inbound, 0::bigint as on_hold
  from base b full join res r on r.stock_key = b.stock_key;
revoke all on public.stock_availability from anon, authenticated;
grant select on public.stock_availability to authenticated;
grant all on public.stock_availability to service_role;

-- ================================================================ save_order (adds product-based lines + reservations)
create or replace function public.save_order(p_order_id uuid, p_order jsonb, p_items jsonb, p_expected_updated_at timestamptz default null)
returns uuid
language plpgsql set search_path = '' as $$
declare v_id uuid := p_order_id; i jsonb; v_item uuid; v_stamp timestamptz; v_mode text;
begin
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Items must be a list.' using errcode = '22023'; end if;
  if v_id is null then
    insert into public.orders (ordered_date, customer_name, address, contact_number, payment_type, tracking_number, note,
                               courier_partner_id, courier_lane_id, courier_category_id, weight_kg, courier_override_minor, courier_reason,
                               extra_packing, extra_packing_manual_minor, extra_packing_reason)
    values (coalesce((p_order ->> 'ordered_date')::date, current_date), p_order ->> 'customer_name', p_order ->> 'address', p_order ->> 'contact_number',
            (p_order ->> 'payment_type')::public.payment_type, nullif(btrim(p_order ->> 'tracking_number'), ''), nullif(btrim(p_order ->> 'note'), ''),
            nullif(p_order ->> 'courier_partner_id', '')::uuid, nullif(p_order ->> 'courier_lane_id', '')::uuid, nullif(p_order ->> 'courier_category_id', '')::uuid,
            nullif(p_order ->> 'weight_kg', '')::numeric, nullif(p_order ->> 'courier_override_minor', '')::bigint, nullif(btrim(p_order ->> 'courier_reason'), ''),
            coalesce(p_order -> 'extra_packing', '[]'::jsonb), nullif(p_order ->> 'extra_packing_manual_minor', '')::bigint, nullif(btrim(p_order ->> 'extra_packing_reason'), ''))
    returning id into v_id;
    if jsonb_array_length(p_items) = 0 then raise exception 'Add at least one item.' using errcode = '23514', hint = 'user'; end if;
  else
    select updated_at, pricing_mode into v_stamp, v_mode from public.orders where id = v_id for update;
    if not found then raise exception 'Order not found.' using errcode = 'P0002'; end if;
    if p_expected_updated_at is not null and v_stamp <> p_expected_updated_at then
      raise exception 'This order was changed by someone else. Reload it and try again.' using errcode = '40001', hint = 'user';
    end if;
    update public.orders set
      customer_name = p_order ->> 'customer_name', address = p_order ->> 'address', contact_number = p_order ->> 'contact_number',
      payment_type = (p_order ->> 'payment_type')::public.payment_type,
      tracking_number = nullif(btrim(p_order ->> 'tracking_number'), ''), note = nullif(btrim(p_order ->> 'note'), ''),
      courier_partner_id = case when v_mode = 'catalog' then nullif(p_order ->> 'courier_partner_id', '')::uuid else courier_partner_id end,
      courier_lane_id = case when v_mode = 'catalog' then nullif(p_order ->> 'courier_lane_id', '')::uuid else courier_lane_id end,
      courier_category_id = case when v_mode = 'catalog' then nullif(p_order ->> 'courier_category_id', '')::uuid else courier_category_id end,
      weight_kg = case when v_mode = 'catalog' then nullif(p_order ->> 'weight_kg', '')::numeric else weight_kg end,
      courier_override_minor = case when v_mode = 'catalog' then nullif(p_order ->> 'courier_override_minor', '')::bigint else courier_override_minor end,
      courier_reason = case when v_mode = 'catalog' then nullif(btrim(p_order ->> 'courier_reason'), '') else courier_reason end,
      extra_packing = case when v_mode = 'catalog' then coalesce(p_order -> 'extra_packing', '[]'::jsonb) else extra_packing end,
      extra_packing_manual_minor = case when v_mode = 'catalog' then nullif(p_order ->> 'extra_packing_manual_minor', '')::bigint else extra_packing_manual_minor end,
      extra_packing_reason = case when v_mode = 'catalog' then nullif(btrim(p_order ->> 'extra_packing_reason'), '') else extra_packing_reason end
     where id = v_id;
    if not found then raise exception 'You cannot edit this order.' using errcode = '42501'; end if;
  end if;

  for i in select * from jsonb_array_elements(p_items) loop
    v_item := nullif(i ->> 'id', '')::uuid;
    if v_item is null then
      if coalesce((i ->> 'cancel')::boolean, false) then continue; end if;
      insert into public.order_items (order_id, category_id, product_id, variant_id, color_id, gsm_id, fabric_id, importer_id, size_id,
                                      print_type_id, print_size_id, print_location_id, packing, tshirt_manual_minor, print_manual_minor, packaging_manual_minor,
                                      manual_reason, design_option, design_id, design_source, sellable_variant_id)
      values (v_id, nullif(i ->> 'category_id', '')::uuid, (i ->> 'product_id')::uuid, (i ->> 'variant_id')::uuid, (i ->> 'color_id')::uuid,
              (i ->> 'gsm_id')::uuid, (i ->> 'fabric_id')::uuid, nullif(i ->> 'importer_id', '')::uuid, (i ->> 'size_id')::uuid,
              (i ->> 'print_type_id')::uuid, nullif(i ->> 'print_size_id', '')::uuid, nullif(i ->> 'print_location_id', '')::uuid,
              coalesce(i -> 'packing', '[]'::jsonb), nullif(i ->> 'tshirt_manual_minor', '')::bigint, nullif(i ->> 'print_manual_minor', '')::bigint,
              nullif(i ->> 'packaging_manual_minor', '')::bigint, nullif(btrim(i ->> 'manual_reason'), ''),
              nullif(btrim(i ->> 'design_option'), ''), nullif(btrim(i ->> 'design_id'), ''), (i ->> 'design_source')::public.design_source, nullif(i ->> 'sellable_variant_id', '')::uuid);
    elsif coalesce((i ->> 'cancel')::boolean, false) then
      update public.order_items set status = 'cancelled' where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
    elsif exists (select 1 from public.order_items where id = v_item and order_id = v_id and sellable_variant_id is not null) then
      continue;   -- product-based lines are never edited in place: cancel the line and add a new one
    else
      update public.order_items set
        category_id = nullif(i ->> 'category_id', '')::uuid, product_id = (i ->> 'product_id')::uuid, variant_id = (i ->> 'variant_id')::uuid,
        color_id = (i ->> 'color_id')::uuid, gsm_id = (i ->> 'gsm_id')::uuid, fabric_id = (i ->> 'fabric_id')::uuid,
        importer_id = nullif(i ->> 'importer_id', '')::uuid, size_id = (i ->> 'size_id')::uuid, print_type_id = (i ->> 'print_type_id')::uuid,
        print_size_id = nullif(i ->> 'print_size_id', '')::uuid, print_location_id = nullif(i ->> 'print_location_id', '')::uuid,
        packing = coalesce(i -> 'packing', '[]'::jsonb), tshirt_manual_minor = nullif(i ->> 'tshirt_manual_minor', '')::bigint,
        print_manual_minor = nullif(i ->> 'print_manual_minor', '')::bigint, packaging_manual_minor = nullif(i ->> 'packaging_manual_minor', '')::bigint,
        manual_reason = nullif(btrim(i ->> 'manual_reason'), ''), design_option = nullif(btrim(i ->> 'design_option'), ''),
        design_id = nullif(btrim(i ->> 'design_id'), ''), design_source = (i ->> 'design_source')::public.design_source
       where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
    end if;
  end loop;
  perform public.sync_order_reservations(v_id);
  return v_id;
end $$;

-- ================================================================ hardening (same rules as 20261212001200)
do $$
declare f text;
begin
  foreach f in array array['public.transfer_movements_before_insert()', 'public.recipes_before_write()', 'public.order_items_variant_fill()',
    'public.stock_reservations_guard()', 'public.reservations_on_item()', 'public.reservations_on_order()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  revoke all on function public.save_recipe_lines(uuid, jsonb), public.activate_recipe(uuid) from public, anon;
  grant execute on function public.save_recipe_lines(uuid, jsonb), public.activate_recipe(uuid) to authenticated, service_role;
  revoke all on function public.save_order(uuid, jsonb, jsonb, timestamptz) from public, anon;
  grant execute on function public.save_order(uuid, jsonb, jsonb, timestamptz) to authenticated, service_role;
end $$;

-- ROLLBACK (manual, only if no product-based order exists yet): drop views stock_availability; restore stock_levels and save_order
-- from 20261212000900_inventory.sql; drop triggers order_items_a0_variant, order_items_reservations, orders_reservations;
-- drop tables stock_reservations, recipe_lines, recipes, transfer_movements; alter table order_items drop the four new columns; drop the functions above.
