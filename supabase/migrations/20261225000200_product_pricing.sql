-- Reusable end products and per-item pricing.
--   component cost = average price paid on receipts: blank garment + one transfer per print (any artwork) + packing
--   item price     = price (defaults to the cost) + margin (percentage markup on the price, or a fixed amount)
--   order total    = items + extra packing + courier
-- Orders saved earlier with an order-level margin keep it; their items carry no margin of their own.

-- ---------------------------------------------------------------- settings
alter table public.app_settings
  add column margin_type text not null default 'percent' check (margin_type in ('percent', 'amount')),
  add column margin_amount_minor bigint not null default 0 check (margin_amount_minor between 0 and 10000000000);
grant update (margin_type, margin_amount_minor) on public.app_settings to authenticated;

create function public._margin_minor(p_price bigint, p_type text, p_value numeric) returns bigint
language sql immutable set search_path = '' as $$
  select case when p_type = 'amount' then round(coalesce(p_value, 0))::bigint
              else floor((p_price * round(coalesce(p_value, 0) * 100) + 5000) / 10000)::bigint end
$$;

-- what makes two configurations the same product: garment + each print's size and place. Artwork and packing do not count.
create function public._config_key(p_variant uuid, p_color uuid, p_gsm uuid, p_fabric uuid, p_size uuid, p_prints jsonb) returns text
language sql immutable set search_path = '' as $$
  select concat_ws(':', p_variant, p_color, p_gsm, p_fabric, p_size) || '|' ||
         coalesce((select string_agg((x ->> 'print_size_id') || '@' || (x ->> 'print_location_id'), ',' order by x ->> 'print_location_id')
                     from jsonb_array_elements(coalesce(p_prints, '[]'::jsonb)) x), '')
$$;

-- ---------------------------------------------------------------- component cost
-- { total_minor, blank_minor, prints_minor, packing_minor, missing: [what has no recorded purchase cost] }
create function public.component_cost(p_variant uuid, p_color uuid, p_gsm uuid, p_fabric uuid, p_size uuid, p_prints jsonb, p_packing jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_blank numeric; v_one numeric; v_prints numeric := 0; v_pack numeric := 0; v_missing text[] := '{}'; p jsonb; l jsonb; v_key text;
begin
  if auth.uid() is not null and not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  v_key := public.stock_key('blank', p_variant, p_color, p_gsm, p_fabric, p_size, null, null, null);
  select sum(quantity * unit_cost_minor)::numeric / nullif(sum(quantity), 0) into v_blank
    from public.stock_movements where stock_key = v_key and movement_type = 'receipt' and unit_cost_minor is not null;
  if v_blank is null then v_missing := v_missing || 'the blank garment'::text; end if;
  for p in select * from jsonb_array_elements(coalesce(p_prints, '[]'::jsonb)) loop
    -- averaged over every artwork, so choosing a different artwork never changes the cost
    select sum(quantity * unit_cost_minor)::numeric / nullif(sum(quantity), 0) into v_one
      from public.transfer_movements
     where movement_type = 'receipt' and unit_cost_minor is not null and split_part(stock_key, ':', 3) = (p ->> 'print_size_id');
    if v_one is null then
      v_missing := v_missing || coalesce((select 'a ' || name || ' print' from public.print_sizes where id = (p ->> 'print_size_id')::uuid), 'a print');
    else v_prints := v_prints + v_one; end if;
  end loop;
  for l in select * from jsonb_array_elements(coalesce(p_packing, '[]'::jsonb)) loop
    v_key := public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid);
    select sum(quantity * unit_cost_minor)::numeric / nullif(sum(quantity), 0) into v_one
      from public.stock_movements where stock_key = v_key and movement_type = 'receipt' and unit_cost_minor is not null;
    if v_one is null then
      v_missing := v_missing || coalesce((select name::text from public.packing_items where id = (l ->> 'packing_item_id')::uuid), 'packing');
    else v_pack := v_pack + v_one * (l ->> 'quantity')::int; end if;
  end loop;
  return jsonb_build_object('blank_minor', round(coalesce(v_blank, 0)), 'prints_minor', round(v_prints), 'packing_minor', round(v_pack),
    'total_minor', round(coalesce(v_blank, 0)) + round(v_prints) + round(v_pack), 'missing', to_jsonb(v_missing));
end $$;

-- every average purchase cost in one call, for the live quote in the browser
create function public.component_costs() returns table (cost_key text, unit_cost_minor numeric)
language sql stable security definer set search_path = '' as $$
  select stock_key, sum(quantity * unit_cost_minor)::numeric / nullif(sum(quantity), 0)
    from public.stock_movements where movement_type = 'receipt' and unit_cost_minor is not null and public.is_active_user() group by stock_key
  union all
  select 'print:' || split_part(stock_key, ':', 3), sum(quantity * unit_cost_minor)::numeric / nullif(sum(quantity), 0)
    from public.transfer_movements where movement_type = 'receipt' and unit_cost_minor is not null and public.is_active_user() group by 1
$$;

-- ---------------------------------------------------------------- products
create table public.catalog_products (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(btrim(name)) between 1 and 160),
  product_id   uuid not null references public.products (id),
  variant_id   uuid not null references public.product_variants (id),
  color_id     uuid not null references public.colors (id),
  gsm_id       uuid not null references public.gsm_options (id),
  fabric_id    uuid not null references public.fabrics (id),
  size_id      uuid not null references public.sizes (id),
  prints       jsonb not null default '[]'::jsonb check (jsonb_typeof(prints) = 'array'),
  packing      jsonb not null default '[]'::jsonb check (jsonb_typeof(packing) = 'array'),
  price_minor  bigint not null check (price_minor between 0 and 10000000000),
  margin_type  text check (margin_type in ('percent', 'amount')),          -- null = use the global margin
  margin_value numeric(14,2) check (margin_value >= 0),
  image_path   text check (image_path ~ '^catalog/[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|webp)$'),
  match_key    text not null,
  archived_at  timestamptz,
  created_by   uuid references public.profiles (id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check ((margin_type is null) = (margin_value is null)),
  check (margin_type is distinct from 'percent' or margin_value <= 1000)
);
create unique index catalog_products_match_uq on public.catalog_products (match_key) where archived_at is null;

create function public.catalog_products_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p jsonb; v_places text[] := '{}';
begin
  if not exists (select 1 from public.product_variants where id = new.variant_id and product_id = new.product_id) then
    raise exception 'That type does not belong to the chosen category.' using errcode = '23514', hint = 'user';
  end if;
  for p in select * from jsonb_array_elements(new.prints) loop
    if not exists (select 1 from public.print_sizes where id = nullif(p ->> 'print_size_id', '')::uuid) then
      raise exception 'Choose the print size for every print.' using errcode = '23514', hint = 'user'; end if;
    if not exists (select 1 from public.print_locations where id = nullif(p ->> 'print_location_id', '')::uuid) then
      raise exception 'Choose where every print goes on the garment.' using errcode = '23514', hint = 'user'; end if;
    if (p ->> 'print_location_id') = any (v_places) then
      raise exception 'Two prints cannot go in the same place on one garment.' using errcode = '23514', hint = 'user'; end if;
    v_places := v_places || (p ->> 'print_location_id');
  end loop;
  new.match_key := public._config_key(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints);
  if new.archived_at is null and exists (select 1 from public.catalog_products c where c.match_key = new.match_key and c.archived_at is null and c.id <> new.id) then
    raise exception 'A product with this garment and these prints already exists.' using errcode = '23505', hint = 'user';
  end if;
  if tg_op = 'INSERT' then new.created_by := auth.uid(); end if;
  return new;
end $$;
create trigger catalog_products_biu before insert or update on public.catalog_products for each row execute function public.catalog_products_before_write();
create trigger catalog_products_updated_at before update on public.catalog_products for each row execute function public.set_updated_at();
create trigger catalog_products_audit after insert or update on public.catalog_products for each row execute function public.audit_row();

alter table public.catalog_products enable row level security;
alter table public.catalog_products force row level security;
revoke all on public.catalog_products from anon, authenticated;
grant all on public.catalog_products to service_role;
grant select, insert, update on public.catalog_products to authenticated;
create policy catalog_products_select on public.catalog_products for select to authenticated using (public.is_active_user());
create policy catalog_products_insert on public.catalog_products for insert to authenticated with check (public.is_admin());
create policy catalog_products_update on public.catalog_products for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- product pictures share the private product-images bucket under catalog/
create policy catalog_images_obj_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_admin() and name ~ '^catalog/[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|webp)$');

-- ---------------------------------------------------------------- order items
alter table public.order_items
  add column unit_price_minor bigint check (unit_price_minor between 0 and 10000000000),   -- the price typed on the item, before margin
  add column margin_type text check (margin_type in ('percent', 'amount')),
  add column margin_value numeric(14,2) check (margin_value >= 0),
  add column cost_minor bigint check (cost_minor >= 0),
  add column catalog_product_id uuid references public.catalog_products (id);              -- set when loaded from the catalogue

alter table public.order_items disable trigger user;
update public.order_items set unit_price_minor = price_minor, margin_type = 'amount', margin_value = 0 where product_id is not null;
alter table public.order_items enable trigger user;

alter table public.order_items drop constraint order_items_shape;
alter table public.order_items add constraint order_items_shape check (
  (style_id is not null and audience is not null and color_id is not null and size_label is not null and product_id is null)
  or (product_id is not null and variant_id is not null and size_id is not null and color_id is not null and gsm_id is not null
      and fabric_id is not null and unit_price_minor is not null and margin_type is not null and margin_value is not null and style_id is null));
grant insert (unit_price_minor, margin_type, margin_value, catalog_product_id) on public.order_items to authenticated;
grant update (unit_price_minor, margin_type, margin_value, catalog_product_id) on public.order_items to authenticated;

create or replace function public.order_items_pricing() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ins boolean := tg_op = 'INSERT';
  v_snap jsonb := '[]'::jsonb; v_prints jsonb := '[]'::jsonb; l jsonb; p jsonb; v_it record; v_qty int; v_seen uuid[] := '{}';
  v_d record; v_locs uuid[] := '{}'; v_first_type uuid; v_same_config boolean := false; v_same_packing boolean := false;
  v_cost jsonb; v_cp public.catalog_products; v_order_margin numeric; s record;
begin
  if new.product_id is null then return new; end if;          -- legacy item: price_minor stays as it was entered then
  if not ins and new.status = 'cancelled' then return new; end if;

  if not ins then
    v_same_config := (new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id)
                       is not distinct from (old.variant_id, old.color_id, old.gsm_id, old.fabric_id, old.size_id)
                     and public._prints_key(new.prints) = public._prints_key(old.prints);
    v_same_packing := public._packing_key(new.packing) = public._packing_key(old.packing);
  end if;

  if v_same_config then
    new.prints := old.prints;
  else
    if ins or new.product_id is distinct from old.product_id then perform public._assert_active('products', new.product_id, 'category'); end if;
    if ins or new.variant_id is distinct from old.variant_id then perform public._assert_active('product_variants', new.variant_id, 'type'); end if;
    if ins or new.size_id is distinct from old.size_id then perform public._assert_active('sizes', new.size_id, 'size'); end if;
    if ins or new.color_id is distinct from old.color_id then perform public._assert_active('colors', new.color_id, 'colour'); end if;
    if ins or new.gsm_id is distinct from old.gsm_id then perform public._assert_active('gsm_options', new.gsm_id, 'GSM'); end if;
    if ins or new.fabric_id is distinct from old.fabric_id then perform public._assert_active('fabrics', new.fabric_id, 'fabric'); end if;
    if not exists (select 1 from public.product_variants where id = new.variant_id and product_id = new.product_id) then
      raise exception 'That type does not belong to the chosen category.' using errcode = '23514', hint = 'user';
    end if;

    if jsonb_typeof(coalesce(new.prints, '[]'::jsonb)) <> 'array' then raise exception 'Prints must be a list.' using errcode = '22023'; end if;
    if jsonb_array_length(coalesce(new.prints, '[]'::jsonb)) > 12 then raise exception 'A line can have up to 12 prints.' using errcode = '23514', hint = 'user'; end if;
    for p in select * from jsonb_array_elements(coalesce(new.prints, '[]'::jsonb)) loop
      if nullif(p ->> 'design_id', '') is null then raise exception 'Choose the artwork for every print.' using errcode = '23514', hint = 'user'; end if;
      if nullif(p ->> 'print_size_id', '') is null then raise exception 'Choose the print size for every print.' using errcode = '23514', hint = 'user'; end if;
      if nullif(p ->> 'print_location_id', '') is null then raise exception 'Choose where every print goes on the garment.' using errcode = '23514', hint = 'user'; end if;
      select d.id, d.name, d.print_type_id, d.archived_at into v_d from public.designs d where d.id = (p ->> 'design_id')::uuid;
      if not found then raise exception 'That artwork does not exist.' using errcode = '23503', hint = 'user'; end if;
      if v_d.print_type_id is null then
        raise exception 'Artwork "%" has no print technique yet. Set it on the Artworks page first.', v_d.name using errcode = '23514', hint = 'user';
      end if;
      if v_d.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.prints) o where o ->> 'design_id' = p ->> 'design_id')) then
        raise exception 'Artwork "%" is deactivated.', v_d.name using errcode = '23514', hint = 'user';
      end if;
      if not exists (select 1 from public.print_sizes where id = (p ->> 'print_size_id')::uuid and print_type_id = v_d.print_type_id) then
        raise exception 'That print size does not belong to the print technique of artwork "%".', v_d.name using errcode = '23514', hint = 'user';
      end if;
      if not exists (select 1 from public.print_locations where id = (p ->> 'print_location_id')::uuid) then
        raise exception 'That print location does not exist.' using errcode = '23503', hint = 'user';
      end if;
      if (p ->> 'print_location_id')::uuid = any (v_locs) then
        raise exception 'Two prints cannot go in the same place on one garment.' using errcode = '23514', hint = 'user';
      end if;
      v_locs := v_locs || (p ->> 'print_location_id')::uuid;
      v_first_type := coalesce(v_first_type, v_d.print_type_id);
      v_prints := v_prints || jsonb_build_object('design_id', v_d.id, 'design_name', v_d.name, 'print_type_id', v_d.print_type_id,
                    'print_size_id', (p ->> 'print_size_id')::uuid, 'print_location_id', (p ->> 'print_location_id')::uuid);
    end loop;
    new.prints := v_prints;
    new.print_type_id := v_first_type; new.print_size_id := null; new.print_location_id := null;   -- summary only; the list is the truth
  end if;
  if new.category_id is not null and (ins or new.category_id is distinct from old.category_id) then perform public._assert_active('categories', new.category_id, 'audience'); end if;
  if new.importer_id is not null and (ins or new.importer_id is distinct from old.importer_id) then perform public._assert_active('importers', new.importer_id, 'importer'); end if;

  -- packing is a list of what goes with the item; it never changes the price
  if v_same_packing then
    new.packing := old.packing;
  else
    if jsonb_typeof(coalesce(new.packing, '[]'::jsonb)) <> 'array' then raise exception 'Packing must be a list.' using errcode = '22023'; end if;
    for l in select * from jsonb_array_elements(coalesce(new.packing, '[]'::jsonb)) loop
      v_qty := (l ->> 'quantity')::int;
      if v_qty is null or v_qty < 1 or v_qty > 1000 then raise exception 'Each packing quantity must be a whole number from 1 to 1000.' using errcode = '23514', hint = 'user'; end if;
      select id, name, archived_at into v_it from public.packing_items where id = (l ->> 'packing_item_id')::uuid;
      if not found then raise exception 'That packing item does not exist.' using errcode = '23503', hint = 'user'; end if;
      if v_it.id = any (v_seen) then raise exception 'Each packing item can be listed once.' using errcode = '23514', hint = 'user'; end if;
      v_seen := v_seen || v_it.id;
      if v_it.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text)) then
        raise exception 'The packing item "%" is deactivated.', v_it.name using errcode = '23514', hint = 'user';
      end if;
      v_snap := v_snap || jsonb_build_object('packing_item_id', v_it.id, 'name', v_it.name, 'quantity', v_qty);
    end loop;
    new.packing := v_snap;
  end if;

  if not v_same_config or not v_same_packing then
    v_cost := public.component_cost(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints, new.packing);
    new.cost_minor := (v_cost ->> 'total_minor')::bigint;
  end if;

  -- a catalogue link only holds while the garment and prints still match that product
  if new.catalog_product_id is not null then
    select * into v_cp from public.catalog_products where id = new.catalog_product_id;
    if not found or v_cp.match_key <> public._config_key(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints) then
      new.catalog_product_id := null; v_cp := null;
    end if;
  end if;

  if new.unit_price_minor is null then
    if v_cp.id is not null then new.unit_price_minor := v_cp.price_minor;
    elsif jsonb_array_length(v_cost -> 'missing') > 0 then
      raise exception 'No purchase cost is recorded for %. Enter the item price.',
        (select string_agg(x, ', ') from jsonb_array_elements_text(v_cost -> 'missing') x) using errcode = '23514', hint = 'user';
    else new.unit_price_minor := new.cost_minor; end if;
  end if;

  select margin_percent into v_order_margin from public.orders where id = new.order_id;
  if v_order_margin > 0 then                       -- saved before item margins: the margin is on the order
    new.margin_type := 'amount'; new.margin_value := 0;
  elsif new.margin_type is null or new.margin_value is null then
    if v_cp.id is not null and v_cp.margin_type is not null then
      new.margin_type := v_cp.margin_type; new.margin_value := v_cp.margin_value;
    else
      select margin_type, margin_percent, margin_amount_minor into s from public.app_settings;
      new.margin_type := s.margin_type;
      new.margin_value := case s.margin_type when 'amount' then s.margin_amount_minor else s.margin_percent end;
    end if;
  end if;
  if new.margin_type = 'percent' and new.margin_value > 1000 then
    raise exception 'A percentage margin can be at most 1000.' using errcode = '23514', hint = 'user';
  end if;

  new.tshirt_price_minor := null; new.print_price_minor := null; new.packaging_price_minor := null;
  new.tshirt_manual_minor := null; new.print_manual_minor := null; new.packaging_manual_minor := null; new.manual_reason := null;
  new.price_minor := new.unit_price_minor + public._margin_minor(new.unit_price_minor, new.margin_type, new.margin_value);
  return new;
end $$;

-- ---------------------------------------------------------------- orders: no new order-level margin, editable extra packing price
create or replace function public.orders_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select currency_code, currency_minor_digits, timezone into s from public.app_settings;
  new.display_id := 'ORD-' || lpad(nextval('public.order_number_seq')::text, 6, '0');
  new.currency_code := s.currency_code;
  new.currency_minor_digits := s.currency_minor_digits;
  if new.ordered_date > (now() at time zone s.timezone)::date then
    raise exception 'The ordered date cannot be in the future.' using errcode = '23514', hint = 'user';
  end if;
  new.status := 'new'; new.completed_at := null; new.cancelled_at := null; new.cancel_reason := null;
  new.cod_collected_at := null; new.items_total_minor := 0;
  new.pricing_mode := 'catalog';
  new.margin_percent := 0;                           -- margin is on each item now
  new := public.orders_price(new, null, true);
  return new;
end $$;

-- extra packing: the price is the sum of the chosen items unless one is typed (any amount, including 0)
create or replace function public._price_packing(p_new jsonb, p_old jsonb, p_manual bigint, p_reason text, out snap jsonb, out total bigint, out reason text)
language plpgsql security definer set search_path = '' as $$
declare l jsonb; v_it record; v_qty int; v_seen uuid[] := '{}'; v_missing text[] := '{}';
begin
  snap := '[]'::jsonb; total := 0;
  if jsonb_typeof(coalesce(p_new, '[]'::jsonb)) <> 'array' then raise exception 'Packing must be a list.' using errcode = '22023'; end if;
  for l in select * from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) loop
    v_qty := (l ->> 'quantity')::int;
    if v_qty is null or v_qty < 1 or v_qty > 1000 then raise exception 'Each packing quantity must be a whole number from 1 to 1000.' using errcode = '23514', hint = 'user'; end if;
    select id, name, unit_price_minor, archived_at into v_it from public.packing_items where id = (l ->> 'packing_item_id')::uuid;
    if not found then raise exception 'That packing item does not exist.' using errcode = '23503', hint = 'user'; end if;
    if v_it.id = any (v_seen) then raise exception 'Each packing item can be listed once.' using errcode = '23514', hint = 'user'; end if;
    v_seen := v_seen || v_it.id;
    if v_it.archived_at is not null and not exists (select 1 from jsonb_array_elements(coalesce(p_old, '[]'::jsonb)) o where o ->> 'packing_item_id' = v_it.id::text) then
      raise exception 'The packing item "%" is deactivated.', v_it.name using errcode = '23514', hint = 'user';
    end if;
    if exists (select 1 from jsonb_array_elements(coalesce(p_old, '[]'::jsonb)) o where o ->> 'packing_item_id' = v_it.id::text and (o ->> 'quantity')::int = v_qty) then
      select jsonb_build_object('packing_item_id', v_it.id, 'name', o ->> 'name', 'quantity', v_qty, 'unit_price_minor', o -> 'unit_price_minor') into l
        from jsonb_array_elements(p_old) o where o ->> 'packing_item_id' = v_it.id::text;
    else
      l := jsonb_build_object('packing_item_id', v_it.id, 'name', v_it.name, 'quantity', v_qty, 'unit_price_minor', v_it.unit_price_minor);
    end if;
    snap := snap || l;
    if l -> 'unit_price_minor' = 'null'::jsonb then v_missing := v_missing || v_it.name::text;
    else total := total + (l ->> 'unit_price_minor')::bigint * v_qty; end if;
  end loop;
  if p_manual is not null then
    total := p_manual; reason := nullif(btrim(p_reason), '');
  elsif array_length(v_missing, 1) > 0 then
    raise exception 'No price is set for: %. Type the extra packing price.', array_to_string(v_missing, ', ') using errcode = '23514', hint = 'user';
  end if;
end $$;

-- ---------------------------------------------------------------- save a configuration as a product
-- Any signed-in staff member may add one from an order; an existing match is left as it is.
create function public.save_item_as_product(p_item uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare i public.order_items; v_key text; v_id uuid; v_name text;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select * into i from public.order_items where id = p_item and product_id is not null;
  if not found then return null; end if;
  v_key := public._config_key(i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id, i.prints);
  select id into v_id from public.catalog_products where match_key = v_key and archived_at is null;
  if found then return v_id; end if;
  select left(concat_ws(' · ', v.name, c.name, s.label, g.label || ' GSM', f.name,
                case jsonb_array_length(i.prints) when 0 then 'plain' when 1 then '1 print' else jsonb_array_length(i.prints) || ' prints' end), 160) into v_name
    from public.product_variants v, public.colors c, public.sizes s, public.gsm_options g, public.fabrics f
   where v.id = i.variant_id and c.id = i.color_id and s.id = i.size_id and g.id = i.gsm_id and f.id = i.fabric_id;
  insert into public.catalog_products (name, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, prints, packing, price_minor, margin_type, margin_value, match_key)
  values (v_name, i.product_id, i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id,
          (select coalesce(jsonb_agg(jsonb_build_object('print_size_id', x ->> 'print_size_id', 'print_location_id', x ->> 'print_location_id')), '[]'::jsonb) from jsonb_array_elements(i.prints) x),
          (select coalesce(jsonb_agg(jsonb_build_object('packing_item_id', x ->> 'packing_item_id', 'quantity', (x ->> 'quantity')::int)), '[]'::jsonb) from jsonb_array_elements(i.packing) x),
          i.unit_price_minor,
          case when i.margin_type = 'amount' and i.margin_value = 0 and (select margin_percent from public.orders where id = i.order_id) > 0 then null else i.margin_type end,
          case when i.margin_type = 'amount' and i.margin_value = 0 and (select margin_percent from public.orders where id = i.order_id) > 0 then null else i.margin_value end,
          v_key)
  returning id into v_id;
  return v_id;
end $$;

-- orphan picture cleanup must not treat product pictures as unused
create or replace function public.list_orphan_images()
returns table (name text, created_at timestamptz)
language plpgsql stable security definer set search_path = public, storage as $$
begin
  if not public.is_admin() then raise exception 'Only an administrator can look for unused pictures.' using errcode = '42501', hint = 'user'; end if;
  return query
    select o.name, o.created_at from storage.objects o
    where o.bucket_id = 'product-images'
      and o.created_at < now() - interval '1 day'
      and not exists (select 1 from public.product_images i where i.storage_path = o.name)
      and not exists (select 1 from public.catalog_products c where c.image_path = o.name)
    order by o.created_at, o.name;
end $$;

create or replace function public.save_order(p_order_id uuid, p_order jsonb, p_items jsonb, p_expected_updated_at timestamptz default null)
returns uuid
language plpgsql set search_path = '' as $$
declare v_id uuid := p_order_id; i jsonb; v_item uuid; v_stamp timestamptz; v_mode text;
begin
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Items must be a list.' using errcode = '22023'; end if;
  if v_id is null then
    insert into public.orders (ordered_date, customer_name, address, contact_number, payment_type, tracking_number, note,
                               courier_partner_id, courier_lane_id, courier_category_id, weight_kg, courier_override_minor, courier_reason,
                               extra_packing, extra_packing_manual_minor, extra_packing_reason, extra_contact_numbers)
    values (coalesce((p_order ->> 'ordered_date')::date, current_date), p_order ->> 'customer_name', p_order ->> 'address', p_order ->> 'contact_number',
            (p_order ->> 'payment_type')::public.payment_type, nullif(btrim(p_order ->> 'tracking_number'), ''), nullif(btrim(p_order ->> 'note'), ''),
            nullif(p_order ->> 'courier_partner_id', '')::uuid, nullif(p_order ->> 'courier_lane_id', '')::uuid, nullif(p_order ->> 'courier_category_id', '')::uuid,
            nullif(p_order ->> 'weight_kg', '')::numeric, nullif(p_order ->> 'courier_override_minor', '')::bigint, nullif(btrim(p_order ->> 'courier_reason'), ''),
            coalesce(p_order -> 'extra_packing', '[]'::jsonb), nullif(p_order ->> 'extra_packing_manual_minor', '')::bigint, nullif(btrim(p_order ->> 'extra_packing_reason'), ''),
            coalesce(p_order -> 'extra_contact_numbers', '[]'::jsonb))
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
      extra_contact_numbers = coalesce(p_order -> 'extra_contact_numbers', '[]'::jsonb),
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

  -- the numbers given on the order become the customer's other numbers; one that belongs to someone else or does not fit is skipped, never an error
  declare v_cust uuid; v_n jsonb;
  begin
    select customer_id into v_cust from public.orders where id = v_id;
    for v_n in select value from jsonb_array_elements(coalesce(p_order -> 'extra_contact_numbers', '[]'::jsonb)) loop
      begin
        perform public.add_customer_phone(v_cust, v_n ->> 'phone', v_n ->> 'label');
      exception when others then null;
      end;
    end loop;
  end;

  -- cancelled items last: swapping an item (new one added, old one cancelled) must not look like cancelling the last open item
  for i in select x.value from jsonb_array_elements(p_items) with ordinality as x(value, ord)
           order by coalesce((x.value ->> 'cancel')::boolean, false), x.ord loop
    v_item := nullif(i ->> 'id', '')::uuid;
    if v_item is null then
      if coalesce((i ->> 'cancel')::boolean, false) then continue; end if;
      insert into public.order_items (order_id, category_id, product_id, variant_id, color_id, gsm_id, fabric_id, importer_id, size_id,
                                      prints, use_ready_made, packing, unit_price_minor, margin_type, margin_value, catalog_product_id,
                                      design_option, design_id, design_source)
      values (v_id, nullif(i ->> 'category_id', '')::uuid, (i ->> 'product_id')::uuid, (i ->> 'variant_id')::uuid, (i ->> 'color_id')::uuid,
              (i ->> 'gsm_id')::uuid, (i ->> 'fabric_id')::uuid, nullif(i ->> 'importer_id', '')::uuid, (i ->> 'size_id')::uuid,
              coalesce(i -> 'prints', '[]'::jsonb), coalesce((i ->> 'use_ready_made')::boolean, false), coalesce(i -> 'packing', '[]'::jsonb), nullif(i ->> 'unit_price_minor', '')::bigint,
              nullif(i ->> 'margin_type', ''), nullif(i ->> 'margin_value', '')::numeric, nullif(i ->> 'catalog_product_id', '')::uuid,
              nullif(btrim(i ->> 'design_option'), ''), nullif(btrim(i ->> 'design_id'), ''), (i ->> 'design_source')::public.design_source)
      returning id into v_item;
      if coalesce((i ->> 'save_as_product')::boolean, false) then perform public.save_item_as_product(v_item); end if;
    elsif coalesce((i ->> 'cancel')::boolean, false) then
      update public.order_items set status = 'cancelled' where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
    else
      update public.order_items set
        category_id = nullif(i ->> 'category_id', '')::uuid, product_id = (i ->> 'product_id')::uuid, variant_id = (i ->> 'variant_id')::uuid,
        color_id = (i ->> 'color_id')::uuid, gsm_id = (i ->> 'gsm_id')::uuid, fabric_id = (i ->> 'fabric_id')::uuid,
        importer_id = nullif(i ->> 'importer_id', '')::uuid, size_id = (i ->> 'size_id')::uuid,
        prints = coalesce(i -> 'prints', '[]'::jsonb), use_ready_made = coalesce((i ->> 'use_ready_made')::boolean, false),
        packing = coalesce(i -> 'packing', '[]'::jsonb), unit_price_minor = nullif(i ->> 'unit_price_minor', '')::bigint,
        margin_type = nullif(i ->> 'margin_type', ''), margin_value = nullif(i ->> 'margin_value', '')::numeric,
        catalog_product_id = nullif(i ->> 'catalog_product_id', '')::uuid,
        design_option = nullif(btrim(i ->> 'design_option'), ''),
        design_id = nullif(btrim(i ->> 'design_id'), ''), design_source = (i ->> 'design_source')::public.design_source
       where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
      if coalesce((i ->> 'save_as_product')::boolean, false) then perform public.save_item_as_product(v_item); end if;
    end if;
  end loop;
  perform public.sync_order_reservations(v_id);
  return v_id;
end $$;

revoke all on function public._margin_minor(bigint, text, numeric), public._config_key(uuid, uuid, uuid, uuid, uuid, jsonb), public.component_cost(uuid, uuid, uuid, uuid, uuid, jsonb, jsonb),
  public.component_costs(), public.save_item_as_product(uuid), public.catalog_products_before_write() from public, anon;
revoke all on function public.catalog_products_before_write() from authenticated;
grant execute on function public._margin_minor(bigint, text, numeric), public._config_key(uuid, uuid, uuid, uuid, uuid, jsonb), public.component_cost(uuid, uuid, uuid, uuid, uuid, jsonb, jsonb),
  public.component_costs(), public.save_item_as_product(uuid) to authenticated, service_role;
grant execute on function public.save_order(uuid, jsonb, jsonb, timestamptz) to authenticated, service_role;
