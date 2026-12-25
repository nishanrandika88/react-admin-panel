-- Editable item total (the margin follows it) on products and order items, and an order discount.
alter table public.catalog_products add column final_price_minor bigint check (final_price_minor between 0 and 10000000000);
alter table public.order_items      add column final_price_minor bigint check (final_price_minor between 0 and 10000000000);
grant insert (final_price_minor), update (final_price_minor) on public.order_items to authenticated;

alter table public.orders
  add column discount_type  text check (discount_type in ('percent', 'amount')),
  add column discount_value numeric(14,2) check (discount_value >= 0),
  add column discount_minor bigint not null default 0 check (discount_minor >= 0),
  add constraint orders_discount_shape check ((discount_type is null) = (discount_value is null)),
  add constraint orders_discount_percent check (discount_type is distinct from 'percent' or discount_value <= 100);
grant insert (discount_type, discount_value), update (discount_type, discount_value) on public.orders to authenticated;

create or replace function public.orders_price(n public.orders, o public.orders, p_insert boolean) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare r record; e record; v_extra int; v_grams numeric; v_base bigint;
begin
  if n.pricing_mode <> 'catalog' and n.extra_packing <> '[]'::jsonb then
    raise exception 'Extra packing cannot be added to an order created before pricing.' using errcode = '23514', hint = 'user';
  end if;
  if n.pricing_mode = 'catalog' and (p_insert or (public._packing_key(n.extra_packing), n.extra_packing_manual_minor, n.extra_packing_reason)
        is distinct from (public._packing_key(o.extra_packing), o.extra_packing_manual_minor, o.extra_packing_reason)) then
    if not p_insert and o.status = 'dispatched' then
      raise exception 'Extra packing cannot change after the order is dispatched.' using errcode = '23514', hint = 'user';
    end if;
    select * into e from public._price_packing(n.extra_packing, case when p_insert then null else o.extra_packing end, n.extra_packing_manual_minor, n.extra_packing_reason);
    n.extra_packing := e.snap; n.extra_packing_minor := e.total; n.extra_packing_reason := e.reason;
  end if;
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
  -- margin applies to item prices only; extra packing and courier are added at their price
  n.margin_minor := floor((n.items_total_minor * round(n.margin_percent * 100) + 5000) / 10000);
  -- discount on items + extra packing, never on the courier charge
  if not p_insert and o.status = 'dispatched' and (n.discount_type, n.discount_value) is distinct from (o.discount_type, o.discount_value) then
    raise exception 'The discount cannot change after the order is dispatched.' using errcode = '23514', hint = 'user';
  end if;
  v_base := n.items_total_minor + n.extra_packing_minor + n.margin_minor;
  n.discount_minor := case when n.discount_value is null then 0
                           when n.discount_type = 'percent' then floor((v_base * round(n.discount_value * 100) + 5000) / 10000)
                           else least(round(n.discount_value)::bigint, v_base) end;
  n.order_total_minor := v_base - n.discount_minor + n.courier_charge_minor;
  return n;
end $$;

CREATE OR REPLACE FUNCTION public.order_items_pricing()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      if not exists (select 1 from public.print_sizes where id = (p ->> 'print_size_id')::uuid) then
        raise exception 'That print size does not exist.' using errcode = '23503', hint = 'user';
      end if;
      if nullif(p ->> 'print_location_id', '') is null then raise exception 'Choose where every print goes on the garment.' using errcode = '23514', hint = 'user'; end if;
      select d.id, d.name, d.print_type_id, d.archived_at into v_d from public.designs d where d.id = (p ->> 'design_id')::uuid;
      if not found then raise exception 'That artwork does not exist.' using errcode = '23503', hint = 'user'; end if;
      if v_d.print_type_id is null then
        raise exception 'Artwork "%" has no print technique yet. Set it on the Artworks page first.', v_d.name using errcode = '23514', hint = 'user';
      end if;
      if v_d.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.prints) o where o ->> 'design_id' = p ->> 'design_id')) then
        raise exception 'Artwork "%" is deactivated.', v_d.name using errcode = '23514', hint = 'user';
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
    if v_cp.id is not null then new.unit_price_minor := v_cp.price_minor; new.final_price_minor := coalesce(new.final_price_minor, v_cp.final_price_minor);
    elsif jsonb_array_length(v_cost -> 'missing') > 0 then
      raise exception 'No purchase cost is recorded for %. Enter the item price.',
        (select string_agg(x, ', ') from jsonb_array_elements_text(v_cost -> 'missing') x) using errcode = '23514', hint = 'user';
    else new.unit_price_minor := new.cost_minor; end if;
  end if;

  select margin_percent into v_order_margin from public.orders where id = new.order_id;
  if v_order_margin > 0 then                       -- saved before item margins: the margin is on the order
    new.margin_type := 'amount'; new.margin_value := 0; new.final_price_minor := null;
  elsif new.margin_type is null or (new.margin_value is null and new.final_price_minor is null) then
    if v_cp.id is not null and v_cp.margin_type is not null then
      new.margin_type := v_cp.margin_type; new.margin_value := v_cp.margin_value;
    else
      select margin_type, margin_percent, margin_amount_minor into s from public.app_settings;
      new.margin_type := s.margin_type;
      new.margin_value := case s.margin_type when 'amount' then s.margin_amount_minor else s.margin_percent end;
    end if;
  end if;
  -- a typed item total is kept exactly; the margin is whatever it leaves over the cost
  if new.final_price_minor is not null then
    if new.final_price_minor < new.unit_price_minor then
      raise exception 'The item total cannot be below the item cost.' using errcode = '23514', hint = 'user';
    end if;
    if new.margin_type = 'percent' and new.unit_price_minor > 0
       and (new.final_price_minor - new.unit_price_minor) <= new.unit_price_minor * 10 then
      new.margin_value := round((new.final_price_minor - new.unit_price_minor) * 100.0 / new.unit_price_minor, 2);
    else
      new.margin_type := 'amount'; new.margin_value := new.final_price_minor - new.unit_price_minor;
    end if;
  end if;
  if new.margin_type = 'percent' and new.margin_value > 1000 then
    raise exception 'A percentage margin can be at most 1000.' using errcode = '23514', hint = 'user';
  end if;

  new.tshirt_price_minor := null; new.print_price_minor := null; new.packaging_price_minor := null;
  new.tshirt_manual_minor := null; new.print_manual_minor := null; new.packaging_manual_minor := null; new.manual_reason := null;
  new.price_minor := coalesce(new.final_price_minor, new.unit_price_minor + public._margin_minor(new.unit_price_minor, new.margin_type, new.margin_value));
  return new;
end $function$;

create or replace function public.save_item_as_product(p_item uuid) returns uuid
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
  insert into public.catalog_products (name, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, prints, packing, price_minor, final_price_minor, margin_type, margin_value, match_key)
  values (v_name, i.product_id, i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id,
          (select coalesce(jsonb_agg(jsonb_build_object('print_size_id', x ->> 'print_size_id', 'print_location_id', x ->> 'print_location_id')), '[]'::jsonb) from jsonb_array_elements(i.prints) x),
          (select coalesce(jsonb_agg(jsonb_build_object('packing_item_id', x ->> 'packing_item_id', 'quantity', (x ->> 'quantity')::int)), '[]'::jsonb) from jsonb_array_elements(i.packing) x),
          i.unit_price_minor, i.final_price_minor,
          case when i.margin_type = 'amount' and i.margin_value = 0 and (select margin_percent from public.orders where id = i.order_id) > 0 then null else i.margin_type end,
          case when i.margin_type = 'amount' and i.margin_value = 0 and (select margin_percent from public.orders where id = i.order_id) > 0 then null else i.margin_value end,
          v_key)
  returning id into v_id;
  return v_id;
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
                               extra_packing, extra_packing_manual_minor, extra_packing_reason, extra_contact_numbers, discount_type, discount_value)
    values (coalesce((p_order ->> 'ordered_date')::date, current_date), p_order ->> 'customer_name', p_order ->> 'address', p_order ->> 'contact_number',
            (p_order ->> 'payment_type')::public.payment_type, nullif(btrim(p_order ->> 'tracking_number'), ''), nullif(btrim(p_order ->> 'note'), ''),
            nullif(p_order ->> 'courier_partner_id', '')::uuid, nullif(p_order ->> 'courier_lane_id', '')::uuid, nullif(p_order ->> 'courier_category_id', '')::uuid,
            nullif(p_order ->> 'weight_kg', '')::numeric, nullif(p_order ->> 'courier_override_minor', '')::bigint, nullif(btrim(p_order ->> 'courier_reason'), ''),
            coalesce(p_order -> 'extra_packing', '[]'::jsonb), nullif(p_order ->> 'extra_packing_manual_minor', '')::bigint, nullif(btrim(p_order ->> 'extra_packing_reason'), ''),
            coalesce(p_order -> 'extra_contact_numbers', '[]'::jsonb),
            nullif(p_order ->> 'discount_type', ''), nullif(p_order ->> 'discount_value', '')::numeric)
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
      discount_type = case when v_mode = 'catalog' then nullif(p_order ->> 'discount_type', '') else discount_type end,
      discount_value = case when v_mode = 'catalog' then nullif(p_order ->> 'discount_value', '')::numeric else discount_value end,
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
                                      prints, use_ready_made, packing, unit_price_minor, margin_type, margin_value, catalog_product_id, final_price_minor,
                                      design_option, design_id, design_source)
      values (v_id, nullif(i ->> 'category_id', '')::uuid, (i ->> 'product_id')::uuid, (i ->> 'variant_id')::uuid, (i ->> 'color_id')::uuid,
              (i ->> 'gsm_id')::uuid, (i ->> 'fabric_id')::uuid, nullif(i ->> 'importer_id', '')::uuid, (i ->> 'size_id')::uuid,
              coalesce(i -> 'prints', '[]'::jsonb), coalesce((i ->> 'use_ready_made')::boolean, false), coalesce(i -> 'packing', '[]'::jsonb), nullif(i ->> 'unit_price_minor', '')::bigint,
              nullif(i ->> 'margin_type', ''), nullif(i ->> 'margin_value', '')::numeric, nullif(i ->> 'catalog_product_id', '')::uuid, nullif(i ->> 'final_price_minor', '')::bigint,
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
        catalog_product_id = nullif(i ->> 'catalog_product_id', '')::uuid, final_price_minor = nullif(i ->> 'final_price_minor', '')::bigint,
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

alter table public.orders drop constraint orders_total_rule;
alter table public.orders add constraint orders_total_rule
  check (order_total_minor = items_total_minor + extra_packing_minor + margin_minor - discount_minor + courier_charge_minor);
