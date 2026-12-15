-- Part 4: stock (blank garments, prints, packing items) as an append-only ledger, price charged for packing,
-- and extra packing items on the order itself (e.g. courier bag).
-- Stock on hand is never typed in: it is receipts + adjustments - what non-cancelled orders use.

-- ---------------------------------------------------------------- stock key
create function public.stock_key(p_kind text, p_variant uuid, p_color uuid, p_gsm uuid, p_fabric uuid, p_size uuid,
                                 p_print_type uuid, p_print_size uuid, p_packing uuid) returns text
language sql immutable set search_path = '' as $$
  select p_kind || ':' || coalesce(p_variant::text, '') || ':' || coalesce(p_color::text, '') || ':' || coalesce(p_gsm::text, '') || ':' ||
         coalesce(p_fabric::text, '') || ':' || coalesce(p_size::text, '') || ':' || coalesce(p_print_type::text, '') || ':' ||
         coalesce(p_print_size::text, '') || ':' || coalesce(p_packing::text, '')
$$;

-- ---------------------------------------------------------------- ledger
create table public.stock_movements (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('blank', 'print', 'packing')),
  movement_type text not null check (movement_type in ('receipt', 'adjustment')),
  moved_on      date not null default current_date,
  quantity      int  not null check (quantity <> 0 and abs(quantity) <= 1000000),
  supplier_id   uuid references public.suppliers (id),
  unit_cost_minor bigint check (unit_cost_minor between 0 and 10000000000),     -- what you paid per unit; blank = not known
  reason        text check (char_length(reason) <= 300),
  note          text check (char_length(note) <= 300),
  -- blank garment: the same key as a t-shirt price
  product_id    uuid, variant_id uuid, color_id uuid references public.colors (id), gsm_id uuid references public.gsm_options (id),
  fabric_id     uuid references public.fabrics (id), size_id uuid,
  -- print work: print type + print size
  print_type_id uuid, print_size_id uuid,
  -- packing item
  packing_item_id uuid references public.packing_items (id),
  stock_key     text generated always as (public.stock_key(kind, variant_id, color_id, gsm_id, fabric_id, size_id, print_type_id, print_size_id, packing_item_id)) stored,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  foreign key (variant_id, product_id) references public.product_variants (id, product_id),
  foreign key (size_id, variant_id) references public.sizes (id, variant_id),
  foreign key (print_size_id, print_type_id) references public.print_sizes (id, print_type_id),
  constraint stock_shape check (
    (kind = 'blank' and product_id is not null and variant_id is not null and color_id is not null and gsm_id is not null and fabric_id is not null and size_id is not null
       and print_type_id is null and print_size_id is null and packing_item_id is null)
    or (kind = 'print' and print_type_id is not null and print_size_id is not null
       and product_id is null and variant_id is null and color_id is null and gsm_id is null and fabric_id is null and size_id is null and packing_item_id is null)
    or (kind = 'packing' and packing_item_id is not null
       and product_id is null and variant_id is null and color_id is null and gsm_id is null and fabric_id is null and size_id is null and print_type_id is null and print_size_id is null)),
  constraint stock_receipt_rule check (movement_type <> 'receipt' or quantity > 0),
  constraint stock_adjust_rule check (movement_type <> 'adjustment' or char_length(btrim(coalesce(reason, ''))) > 0)
);
create index stock_movements_key_idx      on public.stock_movements (stock_key);
create index stock_movements_supplier_idx on public.stock_movements (supplier_id);
create index stock_movements_item_idx     on public.stock_movements (packing_item_id);
create index stock_movements_date_idx     on public.stock_movements (moved_on desc, created_at desc);

create function public.stock_movements_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_today date; v_none boolean;
begin
  new.created_by := auth.uid(); new.created_at := now();
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  if new.moved_on > v_today then raise exception 'The date cannot be in the future.' using errcode = '23514', hint = 'user'; end if;
  if new.movement_type = 'adjustment' and new.supplier_id is not null then raise exception 'An adjustment has no supplier.' using errcode = '23514', hint = 'user'; end if;
  if new.supplier_id is not null then perform public._assert_active('suppliers', new.supplier_id, 'supplier'); end if;
  if new.kind = 'blank' then
    perform public._assert_active('product_variants', new.variant_id, 'product type');
    perform public._assert_active('sizes', new.size_id, 'size');
    perform public._assert_active('colors', new.color_id, 'colour');
    perform public._assert_active('gsm_options', new.gsm_id, 'GSM');
    perform public._assert_active('fabrics', new.fabric_id, 'fabric');
  elsif new.kind = 'print' then
    select is_none into v_none from public.print_types where id = new.print_type_id;
    if v_none then raise exception '"No print" has no stock.' using errcode = '23514', hint = 'user'; end if;
    perform public._assert_active('print_types', new.print_type_id, 'print type');
    perform public._assert_active('print_sizes', new.print_size_id, 'print size');
  else
    perform public._assert_active('packing_items', new.packing_item_id, 'packing item');
  end if;
  return new;
end $$;
create trigger stock_movements_bi before insert on public.stock_movements for each row execute function public.stock_movements_before_insert();
create trigger stock_movements_audit after insert on public.stock_movements for each row execute function public.audit_row();

alter table public.stock_movements enable row level security;
alter table public.stock_movements force row level security;
revoke all on public.stock_movements from anon, authenticated;
grant all on public.stock_movements to service_role;
grant select on public.stock_movements to authenticated;
grant insert (kind, movement_type, moved_on, quantity, supplier_id, unit_cost_minor, reason, note, product_id, variant_id, color_id, gsm_id, fabric_id, size_id,
              print_type_id, print_size_id, packing_item_id) on public.stock_movements to authenticated;
-- append-only: no UPDATE or DELETE for anyone; mistakes are corrected with an adjustment
create policy stock_movements_select on public.stock_movements for select to authenticated using (public.is_active_user());
create policy stock_movements_insert on public.stock_movements for insert to authenticated
  with check (public.is_active_user() and (movement_type = 'receipt' or public.is_admin()));

-- low-stock alert per stock key (admin)
create table public.stock_alerts (
  stock_key  text primary key,
  min_qty    int not null check (min_qty >= 0),
  updated_by uuid references public.profiles (id) default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.stock_alerts enable row level security;
alter table public.stock_alerts force row level security;
revoke all on public.stock_alerts from anon, authenticated;
grant all on public.stock_alerts to service_role;
grant select, insert, update on public.stock_alerts to authenticated;
create policy stock_alerts_select on public.stock_alerts for select to authenticated using (public.is_active_user());
create policy stock_alerts_insert on public.stock_alerts for insert to authenticated with check (public.is_admin());
create policy stock_alerts_update on public.stock_alerts for update to authenticated using (public.is_admin()) with check (public.is_admin());
create trigger stock_alerts_audit after insert or update on public.stock_alerts for each row execute function public.audit_row();

-- ---------------------------------------------------------------- order extras (packing on the order itself)
alter table public.orders
  add column extra_packing jsonb not null default '[]'::jsonb,
  add column extra_packing_minor bigint not null default 0 check (extra_packing_minor >= 0),
  add column extra_packing_manual_minor bigint check (extra_packing_manual_minor between 0 and 10000000000),
  add column extra_packing_reason text check (char_length(extra_packing_reason) <= 300);
alter table public.orders drop constraint orders_total_rule;
alter table public.orders add constraint orders_total_rule
  check (order_total_minor = items_total_minor + extra_packing_minor + margin_minor + courier_charge_minor);

-- packing lines -> snapshot + total. Same rules as an item's packaging.
create function public._price_packing(p_new jsonb, p_old jsonb, p_manual bigint, p_reason text,
                                      out snap jsonb, out total bigint, out reason text)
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
  if array_length(v_missing, 1) > 0 then
    if p_manual is null then
      raise exception 'No price is set for: %. Enter a manual price with a reason, or ask an admin to add the price on the Price list.', array_to_string(v_missing, ', ') using errcode = '23514', hint = 'user';
    end if;
    if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter a reason for the manual packing price.' using errcode = '23514', hint = 'user'; end if;
    total := p_manual; reason := btrim(p_reason);
  elsif p_manual is not null then
    raise exception 'Every packing item has a price, so a manual packing price is not allowed.' using errcode = '23514', hint = 'user';
  end if;
end $$;
revoke all on function public._price_packing(jsonb, jsonb, bigint, text) from public, anon, authenticated;

create or replace function public.orders_price(n public.orders, o public.orders, p_insert boolean) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare r record; e record; v_extra int; v_grams numeric;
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
  -- margin applies to the whole subtotal: item prices plus extra packing
  n.margin_minor := floor(((n.items_total_minor + n.extra_packing_minor) * round(n.margin_percent * 100) + 5000) / 10000);
  n.order_total_minor := n.items_total_minor + n.extra_packing_minor + n.margin_minor + n.courier_charge_minor;
  return n;
end $$;

grant insert (extra_packing, extra_packing_manual_minor, extra_packing_reason) on public.orders to authenticated;
grant update (extra_packing, extra_packing_manual_minor, extra_packing_reason) on public.orders to authenticated;

-- save_order: also takes the order's extra packing (catalog orders only)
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

-- ---------------------------------------------------------------- packing items: stock moves to the ledger
-- the counts typed earlier become opening-stock adjustments, then the editable count is removed
insert into public.stock_movements (kind, movement_type, quantity, reason, packing_item_id, moved_on)
select 'packing', 'adjustment', stock_qty, 'Opening stock (moved from the packing item list)', id, current_date from public.packing_items where stock_qty > 0;
alter table public.packing_items drop column stock_qty;
comment on column public.packing_items.unit_price_minor is 'Price charged to the customer per unit (set on the Price list). What you paid is on the receipts.';
comment on column public.packing_items.supplier_id is 'Deprecated: suppliers are recorded on each receipt.';

-- ---------------------------------------------------------------- stock levels (received + adjusted - used by orders)
create view public.stock_levels with (security_invoker = true) as
with src as (
  select stock_key, kind, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, print_type_id, print_size_id, packing_item_id,
         case when movement_type = 'receipt' then quantity else 0 end::bigint as received,
         case when movement_type = 'adjustment' then quantity else 0 end::bigint as adjusted, 0::bigint as used
    from public.stock_movements
  union all
  select public.stock_key('blank', variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null), 'blank', product_id, variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null,
         0, 0, 1
    from public.order_items where status <> 'cancelled' and variant_id is not null
  union all
  select public.stock_key('print', null, null, null, null, null, i.print_type_id, i.print_size_id, null), 'print', null, null, null, null, null, null, i.print_type_id, i.print_size_id, null,
         0, 0, 1
    from public.order_items i join public.print_types t on t.id = i.print_type_id
   where i.status <> 'cancelled' and not t.is_none and i.print_size_id is not null
  union all
  select public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid), 'packing', null, null, null, null, null, null, null, null,
         (l ->> 'packing_item_id')::uuid, 0, 0, (l ->> 'quantity')::bigint
    from public.order_items i, jsonb_array_elements(i.packing) l where i.status <> 'cancelled'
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
revoke all on public.stock_levels from anon, authenticated;
grant select on public.stock_levels to authenticated;
grant all on public.stock_levels to service_role;
