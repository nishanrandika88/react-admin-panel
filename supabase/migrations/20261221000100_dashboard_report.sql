-- Dashboard report: sales, profit, items sold and what sells fastest, computed where the data is.
--
-- SECURITY INVOKER, so row-level security applies to everything it reads. Profit is only returned to admins (staff do not see
-- costs); for staff `profit_minor` is null.
--
-- What is counted
--   An order counts in the month of its ordered date unless it is cancelled.
--   Sales  = order total without the courier charge (the courier is passed on, not earned), minus refunds recorded on that order.
--   Items  = non-cancelled order lines (one line = one garment).
--   Cost   = what the stock an order holds or used cost, at the average price paid on receipts for that stock line
--            (blank garments, print transfers and packing). Stock with no recorded cost counts as 0 and is reported in `uncosted_units`.
--   Profit = sales - cost.
create function public.dashboard_report(p_from date, p_to date, p_months int default 12) returns jsonb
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
           (coalesce(sum(p.sales_minor), 0) - coalesce(sum(p.cost_minor), 0))::bigint as profit_minor
      from months m left join per_order p on date_trunc('month', p.ordered_date)::date = m.month
     group by m.month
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
      'profit_minor', case when v_admin then (select coalesce(sum(sales_minor - cost_minor), 0) from period) end,
      'uncosted_units', case when v_admin then (select coalesce(sum(uncosted), 0) from period) end),
    'previous', jsonb_build_object(
      'orders', (select count(*) from prev), 'items', (select coalesce(sum(items), 0) from prev),
      'sales_minor', (select coalesce(sum(sales_minor), 0) from prev),
      'profit_minor', case when v_admin then (select coalesce(sum(sales_minor - cost_minor), 0) from prev) end),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('month', month, 'orders', orders, 'items', items, 'sales_minor', sales_minor,
                 'profit_minor', case when v_admin then profit_minor end) order by month), '[]'::jsonb) from series),
    'designs',  (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_designs t),
    'colors',   (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_colors t),
    'sizes',    (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_sizes t),
    'products', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_products t),
    'places',   (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from top_places t)
  ) into v_res;
  return v_res;
end $$;
revoke all on function public.dashboard_report(date, date, int) from public, anon;
grant execute on function public.dashboard_report(date, date, int) to authenticated;
