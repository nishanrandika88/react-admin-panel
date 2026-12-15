-- Part 5: packing scope (per item or per order), default packing lines, and margin on item prices only.

alter table public.packing_items
  add column per_order boolean not null default false,        -- true: used once per order (e.g. courier bag), false: used per item
  add column add_by_default boolean not null default false;   -- pre-filled (quantity 1) on every new item / new order
update public.packing_items set per_order = true, add_by_default = true where lower(name) = 'courier bag';
comment on column public.packing_items.per_order is 'Used once per order (order extra packing only). Otherwise per item (item packing only).';

-- A packing line may only be added where its item belongs. Lines already saved on an order are grandfathered.
create function public._check_packing_scope(p_new jsonb, p_old jsonb, p_per_order boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare l jsonb; v_it record;
begin
  for l in select * from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) loop
    if exists (select 1 from jsonb_array_elements(coalesce(p_old, '[]'::jsonb)) o where o ->> 'packing_item_id' = l ->> 'packing_item_id') then continue; end if;
    select name, per_order into v_it from public.packing_items where id = (l ->> 'packing_item_id')::uuid;
    if found and v_it.per_order is distinct from p_per_order then
      raise exception '%', format(case when p_per_order then '"%s" is packing for each item. Add it to an item, not to the order.'
                                       else '"%s" is packing for the whole order. Add it under Extra packing for this order, not on an item.' end, v_it.name)
        using errcode = '23514', hint = 'user';
    end if;
  end loop;
end $$;
revoke all on function public._check_packing_scope(jsonb, jsonb, boolean) from public, anon, authenticated;

create function public.order_items_packing_scope() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.product_id is null then return new; end if;
  perform public._check_packing_scope(new.packing, case when tg_op = 'UPDATE' then old.packing end, false);
  return new;
end $$;
create trigger order_items_cy_packing_scope before insert or update of packing on public.order_items
  for each row execute function public.order_items_packing_scope();

create function public.orders_packing_scope() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public._check_packing_scope(new.extra_packing, case when tg_op = 'UPDATE' then old.extra_packing end, true);
  return new;
end $$;
create trigger orders_packing_scope before insert or update of extra_packing on public.orders
  for each row execute function public.orders_packing_scope();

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
  -- margin applies to item prices only; extra packing and courier are added at their price
  n.margin_minor := floor((n.items_total_minor * round(n.margin_percent * 100) + 5000) / 10000);
  n.order_total_minor := n.items_total_minor + n.extra_packing_minor + n.margin_minor + n.courier_charge_minor;
  return n;
end $$;

