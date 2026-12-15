-- Connects the admin-managed price tables to orders.
--   item price  = t-shirt price + print price + packaging price   (stored in order_items.price_minor = the item's subtotal)
--   subtotal    = sum of item prices (orders.items_total_minor, cancelled items excluded)
--   margin      = subtotal x the global margin %, SNAPSHOTTED on the order when it is created (half-up, integer math)
--   courier     = first-kg + additional-kg x ceil(extra kg) from the rate table, or a manual override with a reason
--   order total = subtotal + margin + courier
-- Prices are computed by triggers from the selections, so no client can post a price. Everything is snapshotted on the
-- order/item: later changes to price tables, packing prices, courier rates or the global margin never change a saved order.
-- A missing price is an error that tells staff to enter a manual price with a reason. Nothing is guessed.
-- Orders created before this migration are kept as pricing_mode = 'legacy' and are not repriced.

-- ---------------------------------------------------------------- orders
alter table public.orders add column pricing_mode text not null default 'legacy' check (pricing_mode in ('legacy', 'catalog'));
alter table public.orders alter column pricing_mode set default 'catalog';   -- existing rows stay 'legacy'
alter table public.orders
  add column margin_percent numeric(6,2) not null default 0 check (margin_percent between 0 and 1000),
  add column margin_minor   bigint not null default 0 check (margin_minor >= 0),
  add column courier_partner_id  uuid references public.courier_partners (id),
  add column courier_lane_id     uuid references public.courier_lanes (id),
  add column courier_category_id uuid references public.courier_categories (id),
  add column weight_kg           numeric(7,3) check (weight_kg > 0 and weight_kg < 1000),
  add column courier_override_minor bigint check (courier_override_minor between 0 and 10000000000),
  add column courier_reason      text check (char_length(courier_reason) <= 300),
  add column courier_source      text check (courier_source in ('rate', 'override')),
  add column courier_first_kg_minor      bigint,          -- rate snapshot used for this order
  add column courier_additional_kg_minor bigint,
  add column courier_extra_kg            int;
create index orders_courier_partner_idx  on public.orders (courier_partner_id);
create index orders_courier_lane_idx     on public.orders (courier_lane_id);
create index orders_courier_category_idx on public.orders (courier_category_id);

do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'public.orders'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) like '%order_total_minor = (items_total_minor + courier_charge_minor)%'
  loop execute format('alter table public.orders drop constraint %I', c.conname); end loop;
end $$;
alter table public.orders add constraint orders_total_rule check (order_total_minor = items_total_minor + margin_minor + courier_charge_minor);

-- ---------------------------------------------------------------- order_items
alter table public.order_items
  alter column style_id drop not null, alter column audience drop not null, alter column size_label drop not null;
alter table public.order_items
  add column category_id  uuid references public.categories (id),
  add column product_id   uuid,
  add column variant_id   uuid,
  add column size_id      uuid,
  add column gsm_id       uuid references public.gsm_options (id),
  add column fabric_id    uuid references public.fabrics (id),
  add column importer_id  uuid references public.importers (id),
  add column print_type_id     uuid references public.print_types (id),
  add column print_size_id     uuid,
  add column print_location_id uuid,
  add column packing jsonb not null default '[]'::jsonb,                 -- input: [{packing_item_id, quantity}]; stored as a priced snapshot
  add column tshirt_price_minor    bigint check (tshirt_price_minor >= 0),    -- snapshots, set by trigger only
  add column print_price_minor     bigint check (print_price_minor >= 0),
  add column packaging_price_minor bigint check (packaging_price_minor >= 0),
  add column tshirt_manual_minor    bigint check (tshirt_manual_minor between 0 and 10000000000),   -- manual price, only when the catalog has none
  add column print_manual_minor     bigint check (print_manual_minor between 0 and 10000000000),
  add column packaging_manual_minor bigint check (packaging_manual_minor between 0 and 10000000000),
  add column manual_reason text check (char_length(manual_reason) <= 300);

alter table public.print_locations add constraint print_locations_id_size_uq unique (id, print_size_id);
alter table public.order_items
  add foreign key (variant_id, product_id) references public.product_variants (id, product_id),
  add foreign key (size_id, variant_id) references public.sizes (id, variant_id),
  add foreign key (print_size_id, print_type_id) references public.print_sizes (id, print_type_id),
  add foreign key (print_location_id, print_size_id) references public.print_locations (id, print_size_id);
create index order_items_product_idx on public.order_items (product_id);
create index order_items_variant_idx on public.order_items (variant_id);
create index order_items_size_idx    on public.order_items (size_id);
create index order_items_gsm_idx     on public.order_items (gsm_id);
create index order_items_fabric_idx  on public.order_items (fabric_id);
create index order_items_print_type_idx on public.order_items (print_type_id);
create index order_items_category_idx on public.order_items (category_id);
create index order_items_importer_idx on public.order_items (importer_id);

-- an item is either a legacy item (all legacy columns) or a priced catalog item (all new selections)
alter table public.order_items add constraint order_items_shape check (
  (style_id is not null and audience is not null and color_id is not null and size_label is not null and product_id is null)
  or (product_id is not null and variant_id is not null and size_id is not null and color_id is not null and gsm_id is not null
      and fabric_id is not null and print_type_id is not null and tshirt_price_minor is not null and print_price_minor is not null
      and packaging_price_minor is not null and style_id is null));

-- ---------------------------------------------------------------- helpers
create function public._assert_active(p_table text, p_id uuid, p_label text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_off boolean;
begin
  execute format('select archived_at is not null from public.%I where id = $1', p_table) into v_off using p_id;
  if v_off is null then raise exception 'That % does not exist.', p_label using errcode = '23503', hint = 'user'; end if;
  if v_off then raise exception 'The % is deactivated. Choose another.', p_label using errcode = '23514', hint = 'user'; end if;
end $$;
revoke all on function public._assert_active(text, uuid, text) from public, anon, authenticated;

-- comparable form of the packing input (ids and quantities only)
create function public._packing_key(j jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('i', x ->> 'packing_item_id', 'q', x ->> 'quantity') order by x ->> 'packing_item_id'), '[]'::jsonb)
    from jsonb_array_elements(coalesce(j, '[]'::jsonb)) x
$$;

-- ---------------------------------------------------------------- item pricing (snapshot at save)
create function public.order_items_pricing() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ins boolean := tg_op = 'INSERT';
  v_none boolean; v_t bigint; v_p bigint; v_k bigint := 0; v_snap jsonb := '[]'::jsonb;
  v_missing text[] := '{}'; v_manual boolean := false; l jsonb; v_it record; v_qty int; v_seen uuid[] := '{}';
begin
  if new.product_id is null then return new; end if;          -- legacy item: price_minor stays as it was entered then
  if not ins and new.status = 'cancelled' then return new; end if;

  -- inputs unchanged: keep the snapshot exactly as saved
  if not ins and (new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.print_type_id, new.print_size_id,
                  new.tshirt_manual_minor, new.print_manual_minor, new.packaging_manual_minor)
       is not distinct from (old.variant_id, old.color_id, old.gsm_id, old.fabric_id, old.size_id, old.print_type_id, old.print_size_id,
                  old.tshirt_manual_minor, old.print_manual_minor, old.packaging_manual_minor)
     and public._packing_key(new.packing) = public._packing_key(old.packing) then
    new.packing := old.packing; new.manual_reason := old.manual_reason;
    return new;
  end if;

  -- chosen values must exist and be active (checked only for what changed)
  if ins or new.product_id is distinct from old.product_id then perform public._assert_active('products', new.product_id, 'product'); end if;
  if ins or new.variant_id is distinct from old.variant_id then perform public._assert_active('product_variants', new.variant_id, 'product type'); end if;
  if ins or new.size_id is distinct from old.size_id then perform public._assert_active('sizes', new.size_id, 'size'); end if;
  if ins or new.color_id is distinct from old.color_id then perform public._assert_active('colors', new.color_id, 'colour'); end if;
  if ins or new.gsm_id is distinct from old.gsm_id then perform public._assert_active('gsm_options', new.gsm_id, 'GSM'); end if;
  if ins or new.fabric_id is distinct from old.fabric_id then perform public._assert_active('fabrics', new.fabric_id, 'fabric'); end if;
  if ins or new.print_type_id is distinct from old.print_type_id then perform public._assert_active('print_types', new.print_type_id, 'print type'); end if;
  if new.print_size_id is not null and (ins or new.print_size_id is distinct from old.print_size_id) then perform public._assert_active('print_sizes', new.print_size_id, 'print size'); end if;
  if new.print_location_id is not null and (ins or new.print_location_id is distinct from old.print_location_id) then perform public._assert_active('print_locations', new.print_location_id, 'print location'); end if;
  if new.category_id is not null and (ins or new.category_id is distinct from old.category_id) then perform public._assert_active('categories', new.category_id, 'category'); end if;
  if new.importer_id is not null and (ins or new.importer_id is distinct from old.importer_id) then perform public._assert_active('importers', new.importer_id, 'importer'); end if;

  -- the choices must belong together (clear messages instead of a bare foreign-key error)
  if not exists (select 1 from public.product_variants where id = new.variant_id and product_id = new.product_id) then
    raise exception 'That product type does not belong to the chosen product.' using errcode = '23514', hint = 'user';
  end if;
  if not exists (select 1 from public.sizes where id = new.size_id and variant_id = new.variant_id) then
    raise exception 'That size does not belong to the chosen product type.' using errcode = '23514', hint = 'user';
  end if;
  select is_none into v_none from public.print_types where id = new.print_type_id;
  if not v_none and new.print_size_id is not null and not exists (select 1 from public.print_sizes where id = new.print_size_id and print_type_id = new.print_type_id) then
    raise exception 'That print size does not belong to the chosen print type.' using errcode = '23514', hint = 'user';
  end if;
  if not v_none and new.print_location_id is not null and not exists (select 1 from public.print_locations where id = new.print_location_id and print_size_id = new.print_size_id) then
    raise exception 'That print location does not belong to the chosen print size.' using errcode = '23514', hint = 'user';
  end if;

  -- t-shirt
  select price_minor into v_t from public.tshirt_prices
   where variant_id = new.variant_id and color_id = new.color_id and gsm_id = new.gsm_id and fabric_id = new.fabric_id and size_id = new.size_id and archived_at is null;
  if v_t is null then
    if new.tshirt_manual_minor is null then
      raise exception 'No t-shirt price is set for this product type, colour, GSM, fabric and size. Enter a manual price with a reason, or ask an admin to add the price.' using errcode = '23514', hint = 'user';
    end if;
    v_t := new.tshirt_manual_minor; v_manual := true;
  elsif new.tshirt_manual_minor is not null then
    raise exception 'A catalog price now exists for this t-shirt, so a manual price is not allowed. Reload the order.' using errcode = '23514', hint = 'user';
  end if;

  -- print
  if v_none then
    if new.print_size_id is not null or new.print_location_id is not null then
      raise exception 'No print size or location applies when there is no print.' using errcode = '23514', hint = 'user';
    end if;
    if new.print_manual_minor is not null then raise exception 'There is no print price to override.' using errcode = '23514', hint = 'user'; end if;
    v_p := 0;
  else
    if new.print_size_id is null or new.print_location_id is null then
      raise exception 'Choose the print size and location.' using errcode = '23514', hint = 'user';
    end if;
    select price_minor into v_p from public.print_prices
     where print_type_id = new.print_type_id and print_size_id = new.print_size_id and archived_at is null;
    if v_p is null then
      if new.print_manual_minor is null then
        raise exception 'No print price is set for this print type and size. Enter a manual price with a reason, or ask an admin to add the price.' using errcode = '23514', hint = 'user';
      end if;
      v_p := new.print_manual_minor; v_manual := true;
    elsif new.print_manual_minor is not null then
      raise exception 'A catalog price now exists for this print, so a manual price is not allowed. Reload the order.' using errcode = '23514', hint = 'user';
    end if;
  end if;

  -- packaging: sum of unit price x quantity, from the packing items' current prices (snapshotted below)
  if jsonb_typeof(coalesce(new.packing, '[]'::jsonb)) <> 'array' then raise exception 'Packing must be a list.' using errcode = '22023'; end if;
  for l in select * from jsonb_array_elements(coalesce(new.packing, '[]'::jsonb)) loop
    v_qty := (l ->> 'quantity')::int;
    if v_qty is null or v_qty < 1 or v_qty > 1000 then raise exception 'Each packing quantity must be a whole number from 1 to 1000.' using errcode = '23514', hint = 'user'; end if;
    select id, name, unit_price_minor, archived_at into v_it from public.packing_items where id = (l ->> 'packing_item_id')::uuid;
    if not found then raise exception 'That packing item does not exist.' using errcode = '23503', hint = 'user'; end if;
    if v_it.id = any (v_seen) then raise exception 'Each packing item can be listed once.' using errcode = '23514', hint = 'user'; end if;
    v_seen := v_seen || v_it.id;
    if v_it.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text)) then
      raise exception 'The packing item "%" is deactivated.', v_it.name using errcode = '23514', hint = 'user';
    end if;
    -- a line already saved on this item keeps its snapshotted price even if the item's price changed since
    if not ins and exists (select 1 from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text and (o ->> 'quantity')::int = v_qty) then
      select jsonb_build_object('packing_item_id', v_it.id, 'name', o ->> 'name', 'quantity', v_qty, 'unit_price_minor', o -> 'unit_price_minor') into l
        from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text;
    else
      l := jsonb_build_object('packing_item_id', v_it.id, 'name', v_it.name, 'quantity', v_qty, 'unit_price_minor', v_it.unit_price_minor);
    end if;
    v_snap := v_snap || l;
    if l -> 'unit_price_minor' = 'null'::jsonb then v_missing := v_missing || v_it.name::text;
    else v_k := v_k + (l ->> 'unit_price_minor')::bigint * v_qty; end if;
  end loop;
  if array_length(v_missing, 1) > 0 then
    if new.packaging_manual_minor is null then
      raise exception 'No unit price is set for: %. Enter a manual packaging price with a reason, or ask an admin to add the price.', array_to_string(v_missing, ', ') using errcode = '23514', hint = 'user';
    end if;
    v_k := new.packaging_manual_minor; v_manual := true;
  elsif new.packaging_manual_minor is not null then
    raise exception 'Every packing item has a price, so a manual packaging price is not allowed.' using errcode = '23514', hint = 'user';
  end if;

  if v_manual and char_length(btrim(coalesce(new.manual_reason, ''))) = 0 then
    raise exception 'Enter a reason for the manual price.' using errcode = '23514', hint = 'user';
  end if;
  new.manual_reason := case when v_manual then btrim(new.manual_reason) else null end;
  new.tshirt_price_minor := v_t; new.print_price_minor := v_p; new.packaging_price_minor := v_k; new.packing := v_snap;
  new.price_minor := v_t + v_p + v_k;
  return new;
end $$;
create trigger order_items_cz_pricing before insert or update on public.order_items
  for each row execute function public.order_items_pricing();

-- ---------------------------------------------------------------- order pricing (courier, margin, total)
create function public.orders_price(n public.orders, o public.orders, p_insert boolean) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare r record; v_extra int; v_grams numeric;
begin
  if n.pricing_mode = 'catalog' and (p_insert or (n.courier_partner_id, n.courier_lane_id, n.courier_category_id, n.weight_kg, n.courier_override_minor, n.courier_reason)
        is distinct from (o.courier_partner_id, o.courier_lane_id, o.courier_category_id, o.weight_kg, o.courier_override_minor, o.courier_reason)) then
    if n.courier_override_minor is not null then
      if char_length(btrim(coalesce(n.courier_reason, ''))) = 0 then
        raise exception 'Enter a reason for overriding the courier charge.' using errcode = '23514', hint = 'user';
      end if;
      n.courier_charge_minor := n.courier_override_minor; n.courier_source := 'override';
      n.courier_first_kg_minor := null; n.courier_additional_kg_minor := null; n.courier_extra_kg := null;
    else
      if n.courier_partner_id is null or n.courier_lane_id is null or n.courier_category_id is null or n.weight_kg is null then
        raise exception 'Choose the courier partner, lane and category and enter the parcel weight, or enter a manual courier charge with a reason.' using errcode = '23514', hint = 'user';
      end if;
      perform public._assert_active('courier_partners', n.courier_partner_id, 'courier partner');
      perform public._assert_active('courier_lanes', n.courier_lane_id, 'courier lane');
      perform public._assert_active('courier_categories', n.courier_category_id, 'delivery category');
      select first_kg_minor, additional_kg_minor into r from public.courier_rates
       where partner_id = n.courier_partner_id and lane_id = n.courier_lane_id and category_id = n.courier_category_id and archived_at is null;
      if not found or r.first_kg_minor is null or r.additional_kg_minor is null then
        raise exception 'No courier rate is set for this partner, lane and category. Enter a manual charge with a reason, or ask an admin to add the rate.' using errcode = '23514', hint = 'user';
      end if;
      v_grams := round(n.weight_kg * 1000);
      v_extra := case when v_grams <= 1000 then 0 else ceil((v_grams - 1000) / 1000.0)::int end;
      n.courier_charge_minor := r.first_kg_minor + r.additional_kg_minor * v_extra;
      n.courier_source := 'rate'; n.courier_first_kg_minor := r.first_kg_minor; n.courier_additional_kg_minor := r.additional_kg_minor; n.courier_extra_kg := v_extra;
      n.courier_reason := null;
    end if;
  end if;
  n.margin_minor := floor((n.items_total_minor * round(n.margin_percent * 100) + 5000) / 10000);
  n.order_total_minor := n.items_total_minor + n.margin_minor + n.courier_charge_minor;
  return n;
end $$;
revoke all on function public.orders_price(public.orders, public.orders, boolean) from public, anon, authenticated;

create or replace function public.orders_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select currency_code, currency_minor_digits, timezone, margin_percent into s from public.app_settings;
  new.display_id := 'ORD-' || lpad(nextval('public.order_number_seq')::text, 6, '0');
  new.currency_code := s.currency_code;
  new.currency_minor_digits := s.currency_minor_digits;
  if new.ordered_date > (now() at time zone s.timezone)::date then
    raise exception 'The ordered date cannot be in the future.' using errcode = '23514', hint = 'user';
  end if;
  new.status := 'new'; new.completed_at := null; new.cancelled_at := null; new.cancel_reason := null;
  new.cod_collected_at := null; new.items_total_minor := 0;
  new.pricing_mode := 'catalog';
  new.margin_percent := s.margin_percent;            -- snapshot of the global margin at creation
  new := public.orders_price(new, null, true);
  return new;
end $$;

create or replace function public.orders_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_open int; v_pending int;
begin
  if new.id <> old.id or new.display_id <> old.display_id then
    raise exception 'The order ID cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.ordered_date <> old.ordered_date then
    raise exception 'The ordered date is set once and cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.currency_code <> old.currency_code or new.currency_minor_digits <> old.currency_minor_digits then
    raise exception 'The order currency cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.pricing_mode <> old.pricing_mode or new.margin_percent <> old.margin_percent then
    raise exception 'The pricing mode and margin of a saved order cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if old.status in ('completed', 'cancelled') then
    raise exception 'A % order cannot be changed.', old.status using errcode = '23514', hint = 'user';
  end if;

  if new.status <> old.status then
    if not public.order_transition_allowed(old.status, new.status) then
      raise exception 'An order cannot move from % to %.', replace(old.status::text, '_', ' '), replace(new.status::text, '_', ' ')
        using errcode = '23514', hint = 'user';
    end if;
    select count(*) filter (where status <> 'cancelled'), count(*) filter (where status = 'todo')
      into v_open, v_pending from public.order_items where order_id = new.id;
    if new.status in ('in_progress', 'ready') and v_open = 0 then
      raise exception 'Add at least one item before starting this order.' using errcode = '23514', hint = 'user';
    end if;
    if new.status = 'ready' and v_pending > 0 then
      raise exception 'Every item must be Done before the order is Ready (% still To Do).', v_pending using errcode = '23514', hint = 'user';
    end if;
    if new.status = 'dispatched' and coalesce(btrim(new.tracking_number), '') = '' then
      raise exception 'Enter the courier tracking / consignment number before dispatching.' using errcode = '23514', hint = 'user';
    end if;
    if new.status = 'completed' then
      if new.payment_type = 'cod' and new.cod_collected_at is null then
        raise exception 'Mark the COD cash as collected before completing this order.' using errcode = '23514', hint = 'user';
      end if;
      new.completed_at := now();
    end if;
    if new.status = 'cancelled' then
      if char_length(btrim(coalesce(new.cancel_reason, ''))) = 0 then
        raise exception 'Enter a reason for cancelling.' using errcode = '23514', hint = 'user';
      end if;
      new.cancelled_at := now();
    end if;
  else
    new.completed_at := old.completed_at;
    new.cancelled_at := old.cancelled_at;
    if new.cancel_reason is distinct from old.cancel_reason then
      raise exception 'A cancel reason can only be given when cancelling.' using errcode = '23514', hint = 'user';
    end if;
  end if;

  if new.cod_collected_at is distinct from old.cod_collected_at and new.payment_type <> 'cod' then
    raise exception 'Only COD orders have cash collection.' using errcode = '23514', hint = 'user';
  end if;

  -- a cancelled order keeps the totals it had; otherwise courier, margin and total are derived here
  if new.status = 'cancelled' then
    new.order_total_minor := old.order_total_minor; new.margin_minor := old.margin_minor; new.courier_charge_minor := old.courier_charge_minor;
  else
    new := public.orders_price(new, old, false);
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- item guards: tolerate legacy NULLs, lock all content on Ready/Dispatched
create or replace function public.order_items_check_catalog() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.style_id is null then return new; end if;                -- catalog-priced items are validated by order_items_pricing
  if tg_op = 'UPDATE' and new.status = 'cancelled' then return new; end if;
  if tg_op = 'UPDATE'
     and new.style_id = old.style_id and new.audience = old.audience
     and new.size_label = old.size_label and new.color_id = old.color_id then
    return new;
  end if;
  if not exists (select 1 from public.offered_sizes(new.style_id, new.audience) o where lower(o.size_label) = lower(new.size_label)) then
    raise exception 'Size % is not offered for this style and group. Check the catalog.', new.size_label using errcode = '23514', hint = 'user';
  end if;
  if not exists (
    select 1 from public.style_colors sc
      join public.colors c on c.id = sc.color_id and c.archived_at is null
      join public.product_styles s on s.id = sc.style_id and s.archived_at is null
     where sc.style_id = new.style_id and sc.color_id = new.color_id and sc.is_available) then
    raise exception 'That colour is not available for this style.' using errcode = '23514', hint = 'user';
  end if;
  return new;
end $$;

create or replace function public.order_items_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_status public.order_status; v_active int;
  v_skip text[] := array['status', 'done_at', 'cancelled_at', 'updated_at'];
begin
  if new.id <> old.id or new.order_id <> old.order_id or new.line_no <> old.line_no then
    raise exception 'The item number and order cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  select status into v_status from public.orders where id = old.order_id for update;

  if v_status = 'cancelled' then
    if new.status = 'cancelled' and old.status <> 'cancelled' then
      new.cancelled_at := coalesce(new.cancelled_at, now()); new.done_at := null;
      return new;
    end if;
    raise exception 'The order is cancelled, so its items cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if v_status = 'completed' then
    raise exception 'The order is completed, so its items cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if old.status = 'cancelled' then
    raise exception 'A cancelled item cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if v_status in ('ready', 'dispatched')
     and (to_jsonb(new) - v_skip) is distinct from (to_jsonb(old) - v_skip) or (v_status in ('ready', 'dispatched') and new.status is distinct from old.status) then
    raise exception 'Items cannot change on a % order. Move it back to In progress first.', v_status using errcode = '23514', hint = 'user';
  end if;

  if new.status <> old.status then
    if new.status = 'done' then new.done_at := now(); new.cancelled_at := null;
    elsif new.status = 'todo' then new.done_at := null; new.cancelled_at := null;
    elsif new.status = 'cancelled' then
      select count(*) into v_active from public.order_items where order_id = old.order_id and status <> 'cancelled' and id <> old.id;
      if v_active = 0 then
        raise exception 'This is the last open item. Cancel the whole order instead.' using errcode = '23514', hint = 'user';
      end if;
      new.cancelled_at := now(); new.done_at := null;
    end if;
  else
    new.done_at := old.done_at; new.cancelled_at := old.cancelled_at;
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- grants: prices, snapshots and legacy columns are not client-writable
revoke insert (courier_charge_minor) on public.orders from authenticated;
revoke update (courier_charge_minor) on public.orders from authenticated;
grant insert (courier_partner_id, courier_lane_id, courier_category_id, weight_kg, courier_override_minor, courier_reason) on public.orders to authenticated;
grant update (courier_partner_id, courier_lane_id, courier_category_id, weight_kg, courier_override_minor, courier_reason) on public.orders to authenticated;

revoke insert (style_id, audience, size_label, price_minor) on public.order_items from authenticated;
revoke update (style_id, audience, size_label, price_minor) on public.order_items from authenticated;
grant insert (category_id, product_id, variant_id, size_id, gsm_id, fabric_id, importer_id, print_type_id, print_size_id, print_location_id, packing,
              tshirt_manual_minor, print_manual_minor, packaging_manual_minor, manual_reason) on public.order_items to authenticated;
grant update (category_id, product_id, variant_id, size_id, gsm_id, fabric_id, importer_id, print_type_id, print_size_id, print_location_id, packing,
              tshirt_manual_minor, print_manual_minor, packaging_manual_minor, manual_reason) on public.order_items to authenticated;

-- ---------------------------------------------------------------- save_order: create or edit atomically (new payload)
create or replace function public.save_order(p_order_id uuid, p_order jsonb, p_items jsonb, p_expected_updated_at timestamptz default null)
returns uuid
language plpgsql set search_path = '' as $$
declare v_id uuid := p_order_id; i jsonb; v_item uuid; v_stamp timestamptz; v_mode text;
begin
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Items must be a list.' using errcode = '22023'; end if;
  if v_id is null then
    insert into public.orders (ordered_date, customer_name, address, contact_number, payment_type, tracking_number, note,
                               courier_partner_id, courier_lane_id, courier_category_id, weight_kg, courier_override_minor, courier_reason)
    values (coalesce((p_order ->> 'ordered_date')::date, current_date), p_order ->> 'customer_name', p_order ->> 'address', p_order ->> 'contact_number',
            (p_order ->> 'payment_type')::public.payment_type, nullif(btrim(p_order ->> 'tracking_number'), ''), nullif(btrim(p_order ->> 'note'), ''),
            nullif(p_order ->> 'courier_partner_id', '')::uuid, nullif(p_order ->> 'courier_lane_id', '')::uuid, nullif(p_order ->> 'courier_category_id', '')::uuid,
            nullif(p_order ->> 'weight_kg', '')::numeric, nullif(p_order ->> 'courier_override_minor', '')::bigint, nullif(btrim(p_order ->> 'courier_reason'), ''))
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
      courier_reason = case when v_mode = 'catalog' then nullif(btrim(p_order ->> 'courier_reason'), '') else courier_reason end
     where id = v_id;
    if not found then raise exception 'You cannot edit this order.' using errcode = '42501'; end if;
  end if;

  for i in select * from jsonb_array_elements(p_items) loop
    v_item := nullif(i ->> 'id', '')::uuid;
    if v_item is null then
      if coalesce((i ->> 'cancel')::boolean, false) then continue; end if;
      insert into public.order_items (order_id, category_id, product_id, variant_id, color_id, gsm_id, fabric_id, importer_id, size_id,
                                      print_type_id, print_size_id, print_location_id, packing, tshirt_manual_minor, print_manual_minor, packaging_manual_minor,
                                      manual_reason, design_option, design_id, design_source)
      values (v_id, nullif(i ->> 'category_id', '')::uuid, (i ->> 'product_id')::uuid, (i ->> 'variant_id')::uuid, (i ->> 'color_id')::uuid,
              (i ->> 'gsm_id')::uuid, (i ->> 'fabric_id')::uuid, nullif(i ->> 'importer_id', '')::uuid, (i ->> 'size_id')::uuid,
              (i ->> 'print_type_id')::uuid, nullif(i ->> 'print_size_id', '')::uuid, nullif(i ->> 'print_location_id', '')::uuid,
              coalesce(i -> 'packing', '[]'::jsonb), nullif(i ->> 'tshirt_manual_minor', '')::bigint, nullif(i ->> 'print_manual_minor', '')::bigint,
              nullif(i ->> 'packaging_manual_minor', '')::bigint, nullif(btrim(i ->> 'manual_reason'), ''),
              nullif(btrim(i ->> 'design_option'), ''), nullif(btrim(i ->> 'design_id'), ''), (i ->> 'design_source')::public.design_source);
    elsif coalesce((i ->> 'cancel')::boolean, false) then
      update public.order_items set status = 'cancelled' where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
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
  return v_id;
end $$;
