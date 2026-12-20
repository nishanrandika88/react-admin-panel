-- Production tracking (queue -> press -> QC) is removed: the shop presses and sends, so it only added clicks.
-- Stock is used up when an order is dispatched, as before. The recipe link on reservations goes too.

drop trigger orders_production_queue on public.orders;
drop trigger order_items_production_queue on public.order_items;
drop trigger order_items_production_cancel on public.order_items;
drop trigger order_items_production_guard on public.order_items;

drop function public.start_production(uuid, uuid);
drop function public.finish_press(uuid);
drop function public.qc_result(uuid, text, text);
drop function public.send_back_for_rework(uuid, text);
drop function public.set_production_tracking(boolean);
drop function public._prod_load(uuid, boolean);
drop function public.production_on_order();
drop function public.production_on_item_insert();
drop function public.production_on_item_cancel();
drop function public.production_guard_item();
drop function public._prod_queue(uuid, uuid);
drop function public._prod_event(public.production_jobs, text, text, text, text);
drop function public._prod_on();
drop table public.production_events;
drop function public.production_events_immutable();

drop function public.sync_order_reservations(uuid);
alter table public.stock_reservations drop column production_job_id, drop column recipe_line_id;
drop table public.production_jobs;
alter table public.app_settings drop column production_tracking;

drop function public._desired_reservations(uuid);
create function public._desired_reservations(p_order uuid)
returns table (order_item_id uuid, kind text, stock_key text, scope text, quantity int)
language sql stable security definer set search_path = '' as $$
  with live as (
    select i.* from public.order_items i join public.orders o on o.id = i.order_id
     where i.order_id = p_order and i.status <> 'cancelled' and o.status <> 'cancelled' and i.product_id is not null
  ), need as (
    select id as item_id, 'blank'::text as kind, public.stock_key('blank', variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null) as skey, 1 as qty
      from live
    union all
    select id, 'transfer', 'transfer:' || (p ->> 'design_id') || ':' || (p ->> 'print_size_id'), 1
      from live, jsonb_array_elements(live.prints) p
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
