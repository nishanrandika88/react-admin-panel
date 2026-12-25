-- Extra packing on an order is charged at the average purchase cost of each item (from stock receipts), not a price list.
-- Lines already saved on an order keep the figure they were saved with.
create or replace function public._price_packing(p_new jsonb, p_old jsonb, p_manual bigint, p_reason text, out snap jsonb, out total bigint, out reason text)
language plpgsql security definer set search_path = '' as $$
declare l jsonb; v_it record; v_qty int; v_seen uuid[] := '{}'; v_missing text[] := '{}';
begin
  snap := '[]'::jsonb; total := 0;
  if jsonb_typeof(coalesce(p_new, '[]'::jsonb)) <> 'array' then raise exception 'Packing must be a list.' using errcode = '22023'; end if;
  for l in select * from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) loop
    v_qty := (l ->> 'quantity')::int;
    if v_qty is null or v_qty < 1 or v_qty > 1000 then raise exception 'Each packing quantity must be a whole number from 1 to 1000.' using errcode = '23514', hint = 'user'; end if;
    select p.id, p.name, p.archived_at,
           (select round(sum(m.quantity * m.unit_cost_minor)::numeric / nullif(sum(m.quantity), 0))::bigint from public.stock_movements m
             where m.stock_key = public.stock_key('packing', null, null, null, null, null, null, null, p.id)
               and m.movement_type = 'receipt' and m.unit_cost_minor is not null) as unit_price_minor
      into v_it from public.packing_items p where p.id = (l ->> 'packing_item_id')::uuid;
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
    raise exception 'No purchase cost is recorded for: %. Type the extra packing price.', array_to_string(v_missing, ', ') using errcode = '23514', hint = 'user';
  end if;
end $$;
