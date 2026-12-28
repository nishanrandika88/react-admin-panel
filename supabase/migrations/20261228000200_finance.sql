-- Finance: what the shop pays the courier for free deliveries, and the exact figures behind sales and profit.
-- Who pays the courier: free delivery = the shop; otherwise the customer (in the order total, passed on); a returned parcel = the shop
-- (order_returns.courier_cost_minor).

-- Kept beside the order, not on it, so it can be entered after an order is completed or cancelled.
create table public.order_courier_paid (
  order_id     uuid primary key references public.orders (id),
  amount_minor bigint not null check (amount_minor between 1 and 10000000000),
  updated_by   uuid references public.profiles (id) default auth.uid(),
  updated_at   timestamptz not null default now()
);
alter table public.order_courier_paid enable row level security;
alter table public.order_courier_paid force row level security;
create policy order_courier_paid_admin on public.order_courier_paid for select to authenticated using (public.is_admin());
revoke all on public.order_courier_paid from anon, authenticated;
grant select on public.order_courier_paid to authenticated;

create function public.set_order_courier_paid(p_order uuid, p_amount_minor bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if not public.is_admin() then raise exception 'Only an administrator can record what was paid to the courier.' using errcode = '42501', hint = 'user'; end if;
  if p_amount_minor is not null and p_amount_minor not between 0 and 10000000000 then raise exception 'Enter the amount paid to the courier, 0 or more.' using errcode = '23514', hint = 'user'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'That order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if coalesce(p_amount_minor, 0) = 0 then delete from public.order_courier_paid where order_id = p_order; return; end if;
  if o.courier_charge_minor <> 0 then raise exception 'The customer pays the courier on this order. Only a free delivery has a charge we pay.' using errcode = '23514', hint = 'user'; end if;
  insert into public.order_courier_paid (order_id, amount_minor) values (p_order, p_amount_minor)
  on conflict (order_id) do update set amount_minor = excluded.amount_minor, updated_by = auth.uid(), updated_at = now();
end $$;
revoke all on function public.set_order_courier_paid(uuid, bigint) from public, anon;
grant execute on function public.set_order_courier_paid(uuid, bigint) to authenticated, service_role;

-- One row per order dated in the range, with every amount the finance page adds up. Cost of stock is worked out as on the dashboard.
create function public.finance_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_res jsonb;
begin
  if not public.is_admin() then raise exception 'Only an administrator can see the finance figures.' using errcode = '42501', hint = 'user'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a valid date range.' using errcode = '22023', hint = 'user'; end if;

  with
  receipts as (
    select stock_key, quantity, unit_cost_minor, moved_on from public.stock_movements where movement_type = 'receipt'
    union all
    select stock_key, quantity, unit_cost_minor, moved_on from public.transfer_movements where movement_type = 'receipt'
  ),
  avg_cost as (
    select stock_key, sum(quantity * unit_cost_minor)::numeric / nullif(sum(quantity), 0) as unit_cost
      from receipts where unit_cost_minor is not null group by stock_key
  ),
  costs as (
    select r.order_id, round(coalesce(sum(r.quantity * c.unit_cost), 0))::bigint as cost_minor,
           coalesce(sum(r.quantity) filter (where c.unit_cost is null), 0)::int as uncosted
      from public.stock_reservations r left join avg_cost c on c.stock_key = r.stock_key
     where r.status in ('reserved', 'consumed') group by r.order_id
  ),
  returned as (select order_id, sum(courier_cost_minor)::bigint as minor from public.order_returns where status <> 'cancelled' and courier_cost_minor > 0 group by order_id),
  refunds as (select order_id, sum(amount_minor)::bigint as minor from public.order_refunds group by order_id),
  rows as (
    select o.id, o.display_id, o.ordered_date, o.customer_name, o.status, o.payment_status,
           (o.status <> 'cancelled') as live, o.order_total_minor, o.courier_charge_minor,
           coalesce(c.cost_minor, 0) as cost_minor, coalesce(c.uncosted, 0) as uncosted,
           coalesce(p.amount_minor, 0) as free_minor, coalesce(r.minor, 0) as return_minor, coalesce(f.minor, 0) as refunded_minor
      from public.orders o
      left join costs c on c.order_id = o.id left join public.order_courier_paid p on p.order_id = o.id
      left join returned r on r.order_id = o.id left join refunds f on f.order_id = o.id
     where o.ordered_date between p_from and p_to
       and (o.status <> 'cancelled' or p.amount_minor is not null or r.minor is not null or f.minor is not null)
  )
  select jsonb_build_object(
    'orders', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', id, 'display_id', display_id, 'ordered_date', ordered_date, 'customer_name', customer_name, 'status', status, 'payment_status', payment_status,
        'billed_minor', case when live then order_total_minor else 0 end,
        'courier_charged_minor', case when live then courier_charge_minor else 0 end,
        'stock_cost_minor', case when live then cost_minor else 0 end,
        'uncosted_units', case when live then uncosted else 0 end,
        'free_courier_minor', free_minor, 'return_courier_minor', return_minor, 'refunded_minor', refunded_minor)
      order by ordered_date desc, display_id desc), '[]'::jsonb) from rows),
    'stock_bought_minor', (select coalesce(sum(quantity * unit_cost_minor), 0)::bigint from receipts where moved_on between p_from and p_to),
    'currency_code', (select currency_code from public.app_settings),
    'currency_minor_digits', (select currency_minor_digits from public.app_settings)
  ) into v_res;
  return v_res;
end $$;
revoke all on function public.finance_report(date, date) from public, anon;
grant execute on function public.finance_report(date, date) to authenticated, service_role;

create or replace function public.dashboard_report(p_from date, p_to date, p_months int default 12) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_admin boolean := public.is_admin();
  v_days  int := (p_to - p_from) + 1;
  v_months int := greatest(1, least(coalesce(p_months, 12), 36));
  v_res   jsonb;
begin
  if p_from is null or p_to is null or p_to < p_from or v_days > 800 then
    raise exception 'Choose a valid date range.' using errcode = '22023', hint = 'user';
  end if;

  with
  avg_cost as (
    select stock_key, sum(quantity * unit_cost_minor)::numeric / nullif(sum(quantity), 0) as unit_cost
      from (select stock_key, quantity, unit_cost_minor from public.stock_movements where movement_type = 'receipt' and unit_cost_minor is not null
            union all
            select stock_key, quantity, unit_cost_minor from public.transfer_movements where movement_type = 'receipt' and unit_cost_minor is not null) c
     group by stock_key
  ),
  live as (   -- orders that count
    select o.id, o.ordered_date, (o.order_total_minor - o.courier_charge_minor) as gross_minor
      from public.orders o
     where o.status <> 'cancelled'
       and o.ordered_date >= least(p_from - v_days, (date_trunc('month', p_to) - make_interval(months => v_months - 1))::date)
       and o.ordered_date <= p_to
  ),
  return_costs as (   -- paid to the courier for returned parcels; counts even when the order was cancelled afterwards
    select o.ordered_date, r.courier_cost_minor as minor
      from public.order_returns r join public.orders o on o.id = r.order_id
     where r.status <> 'cancelled' and r.courier_cost_minor > 0
    union all   -- and what was paid to deliver an order free of charge
    select o.ordered_date, c.amount_minor
      from public.order_courier_paid c join public.orders o on o.id = c.order_id
  ),
  refunds as (select order_id, sum(amount_minor) as refunded from public.order_refunds group by order_id),
  lines as (select order_id, count(*)::int as n from public.order_items where status <> 'cancelled' group by order_id),
  costs as (
    select r.order_id,
           coalesce(sum(r.quantity * c.unit_cost), 0) as cost_minor,
           coalesce(sum(r.quantity) filter (where c.unit_cost is null), 0) as uncosted
      from public.stock_reservations r left join avg_cost c on c.stock_key = r.stock_key
     where r.status in ('reserved', 'consumed')
     group by r.order_id
  ),
  per_order as (
    select l.id, l.ordered_date, coalesce(n.n, 0) as items,
           l.gross_minor - coalesce(f.refunded, 0) as sales_minor,
           coalesce(c.cost_minor, 0) as cost_minor, coalesce(c.uncosted, 0) as uncosted
      from live l left join lines n on n.order_id = l.id left join refunds f on f.order_id = l.id left join costs c on c.order_id = l.id
  ),
  period as (select * from per_order where ordered_date between p_from and p_to),
  prev   as (select * from per_order where ordered_date between p_from - v_days and p_from - 1),
  months as (
    select m::date as month from generate_series(date_trunc('month', p_to) - make_interval(months => v_months - 1), date_trunc('month', p_to), interval '1 month') m
  ),
  series as (
    select m.month, count(p.id)::int as orders, coalesce(sum(p.items), 0)::int as items, coalesce(sum(p.sales_minor), 0)::bigint as sales_minor,
           (coalesce(sum(p.sales_minor), 0) - coalesce(sum(p.cost_minor), 0)
            - coalesce((select sum(x.minor) from return_costs x where date_trunc('month', x.ordered_date)::date = m.month), 0))::bigint as profit_minor
      from months m left join per_order p on date_trunc('month', p.ordered_date)::date = m.month
     group by m.month
  ),
  days as (   -- each day of the period, when it is short enough to chart by day
    select d::date as day from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d where v_days <= 31
  ),
  daily as (
    select d.day, count(p.id)::int as orders, coalesce(sum(p.items), 0)::int as items, coalesce(sum(p.sales_minor), 0)::bigint as sales_minor,
           (coalesce(sum(p.sales_minor), 0) - coalesce(sum(p.cost_minor), 0)
            - coalesce((select sum(x.minor) from return_costs x where x.ordered_date = d.day), 0))::bigint as profit_minor
      from days d left join per_order p on p.ordered_date = d.day
     group by d.day
  ),
  sold as (   -- one row per live line in the period
    select oi.id, oi.color_id, oi.size_id, oi.product_id, oi.variant_id, oi.prints
      from public.order_items oi join period p on p.id = oi.order_id
     where oi.status <> 'cancelled'
  ),
  top_designs as (
    select d ->> 'design_name' as name, count(distinct s.id)::int as units
      from sold s, jsonb_array_elements(s.prints) d
     where coalesce(d ->> 'design_name', '') <> ''
     group by 1 order by units desc, name limit 5
  ),
  top_colors as (
    select c.name, count(*)::int as units from sold s join public.colors c on c.id = s.color_id group by c.name order by units desc, c.name limit 5
  ),
  top_sizes as (
    select z.label as name, count(*)::int as units from sold s join public.sizes z on z.id = s.size_id group by z.label order by units desc, z.label limit 5
  ),
  top_products as (
    select concat_ws(' › ', p.name, v.name) as name, count(*)::int as units
      from sold s join public.product_variants v on v.id = s.variant_id join public.products p on p.id = v.product_id
     group by 1 order by units desc, name limit 5
  ),
  top_places as (
    select coalesce(pl.name, '?') as name, count(*)::int as units
      from sold s, jsonb_array_elements(s.prints) d left join public.print_locations pl on pl.id = nullif(d ->> 'print_location_id', '')::uuid
     group by 1 order by units desc, name limit 5
  )
  select jsonb_build_object(
    'period', jsonb_build_object(
      'orders', (select count(*) from period), 'items', (select coalesce(sum(items), 0) from period),
      'sales_minor', (select coalesce(sum(sales_minor), 0) from period),
      'profit_minor', case when v_admin then (select coalesce(sum(sales_minor - cost_minor), 0) from period) - (select coalesce(sum(minor), 0) from return_costs where ordered_date between p_from and p_to) end,
      'return_courier_minor', case when v_admin then (select coalesce(sum(minor), 0) from return_costs where ordered_date between p_from and p_to) end,
      'uncosted_units', case when v_admin then (select coalesce(sum(uncosted), 0) from period) end),
    'previous', jsonb_build_object(
      'orders', (select count(*) from prev), 'items', (select coalesce(sum(items), 0) from prev),
      'sales_minor', (select coalesce(sum(sales_minor), 0) from prev),
      'profit_minor', case when v_admin then (select coalesce(sum(sales_minor - cost_minor), 0) from prev) - (select coalesce(sum(minor), 0) from return_costs where ordered_date between p_from - v_days and p_from - 1) end),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('month', month, 'orders', orders, 'items', items, 'sales_minor', sales_minor,
                 'profit_minor', case when v_admin then profit_minor end) order by month), '[]'::jsonb) from series),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'orders', orders, 'items', items, 'sales_minor', sales_minor,
                 'profit_minor', case when v_admin then profit_minor end) order by day), '[]'::jsonb) from daily),
    'designs',  (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_designs t),
    'colors',   (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_colors t),
    'sizes',    (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_sizes t),
    'products', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_products t),
    'places',   (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_places t)
  ) into v_res;
  return v_res;
end $$;
