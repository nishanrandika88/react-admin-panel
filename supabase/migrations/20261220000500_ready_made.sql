-- Ready-made pieces: printed shirts that came back in good condition (for example a failed delivery).
-- A printed shirt can never go back on the shelf as a blank, but it can be sold again as exactly what it is:
-- same shirt (type, colour, GSM, fabric, size) and same prints (artwork, print size, place).
-- They are counted per exact combination ("finished:<shirt>:<prints>"). An order line may use one instead of a
-- blank shirt and new prints; then the ready-made piece is held at save and used up at dispatch, like other stock.

create table public.finished_movements (
  id             uuid primary key default gen_random_uuid(),
  movement_type  text not null check (movement_type in ('receipt', 'adjustment')),
  quantity       int  not null check (quantity <> 0 and abs(quantity) <= 100000),
  moved_on       date not null default current_date,
  product_id     uuid not null references public.products (id),
  variant_id     uuid not null references public.product_variants (id),
  color_id       uuid not null references public.colors (id),
  gsm_id         uuid not null references public.gsm_options (id),
  fabric_id      uuid not null references public.fabrics (id),
  size_id        uuid not null,
  prints         jsonb not null check (jsonb_typeof(prints) = 'array' and jsonb_array_length(prints) > 0),
  stock_key      text not null,
  reason         text check (char_length(reason) <= 300),
  return_line_id uuid unique,
  created_by     uuid references public.profiles (id) default auth.uid(),
  created_at     timestamptz not null default now(),
  foreign key (size_id, variant_id) references public.sizes (id, variant_id),
  check (movement_type <> 'receipt' or quantity > 0),
  check (movement_type <> 'adjustment' or char_length(btrim(coalesce(reason, ''))) > 0)
);
create index finished_movements_key_idx on public.finished_movements (stock_key);

-- the same key for a garment and its prints, wherever it is built
create function public._finished_key(p_variant uuid, p_color uuid, p_gsm uuid, p_fabric uuid, p_size uuid, p_prints jsonb) returns text
language sql immutable set search_path = '' as $$
  select 'finished:' || concat_ws(':', p_variant, p_color, p_gsm, p_fabric, p_size) || ':' ||
         coalesce((select string_agg((x ->> 'design_id') || '.' || (x ->> 'print_size_id') || '.' || (x ->> 'print_location_id'), ',' order by x ->> 'print_location_id')
                     from jsonb_array_elements(p_prints) x), '')
$$;

create function public.finished_movements_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.stock_key := public._finished_key(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints);
  new.created_by := auth.uid();
  return new;
end $$;
create trigger finished_movements_bi before insert on public.finished_movements for each row execute function public.finished_movements_before_insert();
create function public.finished_movements_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'Stock history cannot be changed or removed. Record an adjustment instead.' using errcode = '23514', hint = 'user'; end $$;
create trigger finished_movements_no_change before update or delete on public.finished_movements for each row execute function public.finished_movements_immutable();
create trigger finished_movements_audit after insert on public.finished_movements for each row execute function public.audit_row();

alter table public.finished_movements enable row level security;
alter table public.finished_movements force row level security;
revoke all on public.finished_movements from anon, authenticated;
grant all on public.finished_movements to service_role;
grant select on public.finished_movements to authenticated;
create policy finished_movements_select on public.finished_movements for select to authenticated using (public.is_active_user());

-- an admin writes off (or corrects) ready-made pieces, with a reason
create function public.adjust_ready_made(p_key text, p_quantity int, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.finished_movements;
begin
  if not public.is_admin() then raise exception 'Only an administrator can adjust stock.' using errcode = '42501', hint = 'user'; end if;
  select * into m from public.finished_movements where stock_key = p_key order by created_at limit 1;
  if not found then raise exception 'That ready-made item does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if p_quantity is null or p_quantity = 0 then raise exception 'Enter how many to add or remove.' using errcode = '23514', hint = 'user'; end if;
  insert into public.finished_movements (movement_type, quantity, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, prints, reason)
  values ('adjustment', p_quantity, m.product_id, m.variant_id, m.color_id, m.gsm_id, m.fabric_id, m.size_id, m.prints, p_reason);
end $$;

-- ---------------------------------------------------------------- reservations and availability
alter table public.stock_reservations drop constraint stock_reservations_kind_check;
alter table public.stock_reservations add constraint stock_reservations_kind_check check (kind in ('blank', 'transfer', 'packing', 'finished'));

alter table public.order_items add column use_ready_made boolean not null default false, add column ready_made_key text;
grant insert (use_ready_made) on public.order_items to authenticated;
grant update (use_ready_made) on public.order_items to authenticated;

-- sets ready_made_key once the pricing trigger has normalised the prints ('z' sorts after the pricing trigger)
create function public.order_items_ready_made() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.use_ready_made then
    if jsonb_array_length(new.prints) = 0 then raise exception 'A ready-made piece has prints. Add them, or do not use a ready-made piece.' using errcode = '23514', hint = 'user'; end if;
    new.ready_made_key := public._finished_key(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints);
  else new.ready_made_key := null; end if;
  return new;
end $$;
create trigger order_items_z_ready_made before insert or update on public.order_items for each row execute function public.order_items_ready_made();

drop function public.sync_order_reservations(uuid);
drop function public._desired_reservations(uuid);
create function public._desired_reservations(p_order uuid)
returns table (order_item_id uuid, kind text, stock_key text, scope text, quantity int)
language sql stable security definer set search_path = '' as $$
  with live as (
    select i.* from public.order_items i join public.orders o on o.id = i.order_id
     where i.order_id = p_order and i.status <> 'cancelled' and o.status <> 'cancelled' and i.product_id is not null
  ), need as (
    select id as item_id, 'blank'::text as kind, public.stock_key('blank', variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null) as skey, 1 as qty
      from live where not use_ready_made
    union all
    select id, 'finished', ready_made_key, 1 from live where use_ready_made
    union all
    select id, 'transfer', 'transfer:' || (p ->> 'design_id') || ':' || (p ->> 'print_size_id'), 1
      from live, jsonb_array_elements(live.prints) p where not live.use_ready_made
    union all
    select id, 'packing', public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid), (l ->> 'quantity')::int
      from live, jsonb_array_elements(live.packing) l
  ), per_item as (
    select item_id, kind, skey, sum(qty)::int as qty from need group by item_id, kind, skey
  )
  select item_id, kind, skey, item_id::text || ':' || skey, qty from per_item
  union all
  select null::uuid, 'packing', public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid),
         'order:' || public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid), (l ->> 'quantity')::int
    from public.orders o, jsonb_array_elements(o.extra_packing) l
   where o.id = p_order and o.status <> 'cancelled'
$$;
revoke all on function public._desired_reservations(uuid) from public, anon, authenticated;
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
  insert into public.stock_reservations (order_id, order_item_id, kind, stock_key, scope, quantity)
  select p_order, d.order_item_id, d.kind, d.stock_key, d.scope, d.quantity
    from public._desired_reservations(p_order) d
   where not exists (select 1 from public.stock_reservations r where r.order_id = p_order and r.scope = d.scope and r.status = 'reserved');
end $$;
revoke all on function public.sync_order_reservations(uuid) from public, anon;
grant execute on function public.sync_order_reservations(uuid) to authenticated, service_role;

create or replace view public.stock_availability with (security_invoker = true) as
with base as (
  select stock_key, kind, on_hand from public.stock_levels
  union all
  select stock_key, 'transfer', sum(quantity) from public.transfer_movements group by stock_key
  union all
  select stock_key, 'finished', sum(quantity) from public.finished_movements group by stock_key
), res as (
  select stock_key, (array_agg(kind))[1] as kind,
         coalesce(sum(quantity) filter (where status = 'reserved'), 0) as reserved,
         coalesce(sum(quantity) filter (where status = 'consumed'), 0) as consumed
    from public.stock_reservations group by stock_key
), inb as (
  select pl.stock_key, (array_agg(pl.kind))[1] as kind, sum(pl.quantity - pl.received_qty) as inbound
    from public.purchase_lines pl join public.purchase_orders po on po.id = pl.purchase_id
   where po.status in ('ordered', 'partly_received') group by pl.stock_key
), hld as (
  select stock_key, 'blank'::text as kind, count(*) as on_hold from public.return_lines
   where disposition = 'hold' and hold_resolved_at is null and voided_at is null and stock_key is not null group by stock_key
)
select k.stock_key, coalesce(b.kind, r.kind, i.kind, h.kind) as kind,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0))::bigint as on_hand,
       coalesce(r.reserved, 0)::bigint as reserved,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0) - coalesce(r.reserved, 0))::bigint as available,
       coalesce(i.inbound, 0)::bigint as inbound, coalesce(h.on_hold, 0)::bigint as on_hold
  from (select stock_key from base union select stock_key from res union select stock_key from inb union select stock_key from hld) k
  left join base b on b.stock_key = k.stock_key left join res r on r.stock_key = k.stock_key
  left join inb i on i.stock_key = k.stock_key left join hld h on h.stock_key = k.stock_key;

-- ---------------------------------------------------------------- returns: resell
alter table public.return_lines add column finished_movement_id uuid unique references public.finished_movements (id);
alter table public.return_lines drop constraint return_lines_hold_resolved_to_check;
alter table public.return_lines add constraint return_lines_hold_resolved_to_check check (hold_resolved_to in ('restock', 'scrap', 'resell'));

-- put one returned printed piece in ready-made stock (+1, linked to the return line)
create function public._return_resell(p_line uuid, p_display text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare i public.order_items; v_move uuid; v_today date;
begin
  select oi.* into i from public.order_items oi join public.return_lines rl on rl.order_item_id = oi.id where rl.id = p_line;
  if jsonb_array_length(i.prints) = 0 then
    raise exception 'Only a printed piece can be kept as ready-made. An unprinted shirt goes back as a blank (restock).' using errcode = '23514', hint = 'user';
  end if;
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  insert into public.finished_movements (movement_type, quantity, moved_on, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, prints, reason, return_line_id)
  values ('receipt', 1, v_today, i.product_id, i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id, i.prints, 'Returned in good condition: ' || p_display, p_line)
  returning id into v_move;
  return v_move;
end $$;
revoke all on function public._return_resell(uuid, text), public.finished_movements_before_insert(), public.finished_movements_immutable(), public.order_items_ready_made() from public, anon, authenticated;
revoke all on function public.adjust_ready_made(text, int, text) from public, anon;
grant execute on function public.adjust_ready_made(text, int, text) to authenticated, service_role;

create or replace function public.receive_return(p_return uuid, p_lines jsonb, p_received_on date) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.order_returns; l jsonb; rl public.return_lines; v_disp public.disposition; v_note text; v_seen int := 0; v_total int; v_today date; v_move uuid; v_fin uuid;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  select * into r from public.order_returns where id = p_return for update;
  if not found then raise exception 'That return does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'expected' then raise exception 'This return is already %.', r.status using errcode = '23514', hint = 'user'; end if;
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  if p_received_on is null or p_received_on > v_today then raise exception 'Enter a valid date that is not in the future.' using errcode = '23514', hint = 'user'; end if;
  select count(*) into v_total from public.return_lines where return_id = p_return and voided_at is null;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'Choose what to do with each item.' using errcode = '23514', hint = 'user'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    select * into rl from public.return_lines where id = (l ->> 'line_id')::uuid and return_id = p_return and voided_at is null for update;
    if not found then raise exception 'One of those items is not part of this return.' using errcode = '23514', hint = 'user'; end if;
    if rl.disposition is not null then raise exception 'An item was listed twice.' using errcode = '23514', hint = 'user'; end if;
    begin v_disp := (l ->> 'disposition')::public.disposition; exception when others then v_disp := null; end;
    if v_disp is null then raise exception 'Choose what to do with every item.' using errcode = '23514', hint = 'user'; end if;
    v_note := nullif(btrim(l ->> 'note'), '');
    if v_disp in ('scrap', 'hold') and v_note is null then raise exception 'Say why an item is scrapped or held (e.g. stained, wrong size sent).' using errcode = '23514', hint = 'user'; end if;
    v_move := null; v_fin := null;
    if v_disp = 'restock' then perform public._return_assert_restock(rl); v_move := public._return_restock(rl.id, r.display_id);
    elsif v_disp = 'resell' then v_fin := public._return_resell(rl.id, r.display_id); end if;
    update public.return_lines set disposition = v_disp, condition_note = v_note, restock_movement_id = v_move, finished_movement_id = v_fin where id = rl.id;
    v_seen := v_seen + 1;
  end loop;
  if v_seen <> v_total then raise exception 'Every item in the return must be inspected (% of % given).', v_seen, v_total using errcode = '23514', hint = 'user'; end if;
  update public.order_returns set status = 'received', received_on = p_received_on where id = p_return;
end $$;

create or replace function public.resolve_hold(p_line uuid, p_to public.disposition, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare rl public.return_lines; r public.order_returns; v_move uuid; v_fin uuid;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  if p_to = 'hold' then raise exception 'Choose restock, resell or scrap.' using errcode = '23514', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Enter a note for the decision.' using errcode = '23514', hint = 'user'; end if;
  select * into rl from public.return_lines where id = p_line and voided_at is null for update;
  if not found then raise exception 'That item does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if rl.disposition is distinct from 'hold' or rl.hold_resolved_at is not null then raise exception 'That item is not on hold.' using errcode = '23514', hint = 'user'; end if;
  select * into r from public.order_returns where id = rl.return_id;
  if p_to = 'restock' then perform public._return_assert_restock(rl); v_move := public._return_restock(rl.id, r.display_id);
  elsif p_to = 'resell' then v_fin := public._return_resell(rl.id, r.display_id); end if;
  update public.return_lines set hold_resolved_at = now(), hold_resolved_to = p_to, hold_note = btrim(p_note), restock_movement_id = v_move, finished_movement_id = v_fin where id = p_line;
end $$;

-- save_order also carries the ready-made choice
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

revoke all on function public._finished_key(uuid, uuid, uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function public._finished_key(uuid, uuid, uuid, uuid, uuid, jsonb) to authenticated, service_role;
