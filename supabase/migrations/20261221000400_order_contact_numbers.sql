-- Several contact numbers on an order.
--
-- An order keeps its main contact number (contact_number) and up to 4 more (extra_contact_numbers: a list of {phone, label}), so the courier or
-- staff have a second number to try. The numbers are also added to the customer's other numbers (see 20261221000300), unless they already
-- belong to another customer. save_order takes them in the order payload as `extra_contact_numbers`.
alter table public.orders add column extra_contact_numbers jsonb not null default '[]'::jsonb check (jsonb_typeof(extra_contact_numbers) = 'array');
grant insert (extra_contact_numbers) on public.orders to authenticated;
grant update (extra_contact_numbers) on public.orders to authenticated;

create function public.orders_check_extra_numbers() returns trigger
language plpgsql set search_path = '' as $$
declare e jsonb; v_phone text; v_label text; v_out jsonb := '[]'::jsonb; v_keys text[] := array[]::text[]; v_key text;
begin
  if tg_op = 'UPDATE' and new.extra_contact_numbers = old.extra_contact_numbers and new.contact_number = old.contact_number then return new; end if;
  if jsonb_array_length(new.extra_contact_numbers) > 4 then raise exception 'An order can have up to 4 other numbers.' using errcode = '23514', hint = 'user'; end if;
  for e in select value from jsonb_array_elements(new.extra_contact_numbers) loop
    if jsonb_typeof(e) <> 'object' then raise exception 'The other numbers are not valid.' using errcode = '23514', hint = 'user'; end if;
    v_phone := btrim(coalesce(e ->> 'phone', '')); v_label := nullif(btrim(coalesce(e ->> 'label', '')), '');
    if v_phone !~ '^\+?[0-9 ()-]{7,20}$' or char_length(regexp_replace(v_phone, '\D', '', 'g')) not between 7 and 15 then
      raise exception 'Each other number needs 7 to 15 digits. A leading + is fine.' using errcode = '23514', hint = 'user'; end if;
    if v_label is not null and char_length(v_label) > 30 then raise exception 'A label can be up to 30 characters.' using errcode = '23514', hint = 'user'; end if;
    v_key := public.phone_key(v_phone);
    if v_key = public.phone_key(new.contact_number) then raise exception 'That number is already the main contact number.' using errcode = '23514', hint = 'user'; end if;
    if v_key = any (v_keys) then raise exception 'The same number is listed twice.' using errcode = '23514', hint = 'user'; end if;
    v_keys := v_keys || v_key;
    v_out := v_out || jsonb_build_array(jsonb_build_object('phone', v_phone, 'label', v_label));
  end loop;
  new.extra_contact_numbers := v_out;
  return new;
end $$;
create trigger orders_c_extra_numbers before insert or update on public.orders for each row execute function public.orders_check_extra_numbers();
revoke all on function public.orders_check_extra_numbers() from public, anon, authenticated;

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
                                      prints, use_ready_made, packing, tshirt_manual_minor, print_manual_minor, packaging_manual_minor,
                                      manual_reason, design_option, design_id, design_source)
      values (v_id, nullif(i ->> 'category_id', '')::uuid, (i ->> 'product_id')::uuid, (i ->> 'variant_id')::uuid, (i ->> 'color_id')::uuid,
              (i ->> 'gsm_id')::uuid, (i ->> 'fabric_id')::uuid, nullif(i ->> 'importer_id', '')::uuid, (i ->> 'size_id')::uuid,
              coalesce(i -> 'prints', '[]'::jsonb), coalesce((i ->> 'use_ready_made')::boolean, false), coalesce(i -> 'packing', '[]'::jsonb), nullif(i ->> 'tshirt_manual_minor', '')::bigint,
              nullif(i ->> 'print_manual_minor', '')::bigint, nullif(i ->> 'packaging_manual_minor', '')::bigint, nullif(btrim(i ->> 'manual_reason'), ''),
              nullif(btrim(i ->> 'design_option'), ''), nullif(btrim(i ->> 'design_id'), ''), (i ->> 'design_source')::public.design_source);
    elsif coalesce((i ->> 'cancel')::boolean, false) then
      update public.order_items set status = 'cancelled' where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
    else
      update public.order_items set
        category_id = nullif(i ->> 'category_id', '')::uuid, product_id = (i ->> 'product_id')::uuid, variant_id = (i ->> 'variant_id')::uuid,
        color_id = (i ->> 'color_id')::uuid, gsm_id = (i ->> 'gsm_id')::uuid, fabric_id = (i ->> 'fabric_id')::uuid,
        importer_id = nullif(i ->> 'importer_id', '')::uuid, size_id = (i ->> 'size_id')::uuid,
        prints = coalesce(i -> 'prints', '[]'::jsonb), use_ready_made = coalesce((i ->> 'use_ready_made')::boolean, false),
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

grant execute on function public.save_order(uuid, jsonb, jsonb, timestamptz) to authenticated, service_role;
