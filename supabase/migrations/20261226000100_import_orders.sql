-- Importing past orders (admin). Each order is saved completely or not at all: reference values and artworks that are
-- missing, the catalogue product, the stock bought for it, the order, its statuses, any return and refund.
-- A dry run does all of that and then rolls it back, so the preview shows exactly what the real import would do.

create table public.imported_orders (
  ref        text primary key check (char_length(ref) between 1 and 60),   -- the number used in the spreadsheet
  order_id   uuid not null references public.orders (id),
  created_at timestamptz not null default now()
);
alter table public.imported_orders enable row level security;
alter table public.imported_orders force row level security;
revoke all on public.imported_orders from anon, authenticated;
grant all on public.imported_orders to service_role;
grant select on public.imported_orders to authenticated;
create policy imported_orders_select on public.imported_orders for select to authenticated using (public.is_admin());

-- while an order is being imported, it was completed / delivered on its own date, not today
create function public.orders_import_dates() returns trigger
language plpgsql set search_path = '' as $$
declare v_at timestamptz := nullif(current_setting('app.import_date', true), '')::timestamptz;
begin
  if v_at is null then return new; end if;
  if new.completed_at is distinct from old.completed_at and new.completed_at is not null then new.completed_at := v_at; end if;
  if new.delivered_at is distinct from old.delivered_at and new.delivered_at is not null then new.delivered_at := v_at; end if;
  return new;
end $$;
create trigger orders_z_import_dates before update on public.orders for each row execute function public.orders_import_dates();

-- find a name in a reference list, adding it when it is not there. Capitals, spaces, hyphens and the "·" the system
-- puts between a packing item and its variation do not matter: "Ziplock Bag 10' 14'" is "Ziplock Bag · 10' 14'"
create function public._import_key(p text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(lower(p), '[[:space:]·-]+', '', 'g')
$$;
create function public._import_ref(p_table text, p_name text, p_extra jsonb default '{}'::jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_col text; v_name text := btrim(coalesce(p_name, ''));
begin
  if v_name = '' then return null; end if;
  v_col := case p_table when 'sizes' then 'label' when 'gsm_options' then 'label' else 'name' end;
  execute format('select id from public.%I where public._import_key(%I) = public._import_key($1) order by archived_at nulls first, created_at limit 1', p_table, v_col) into v_id using v_name;
  if v_id is not null then return v_id; end if;
  if p_table = 'sizes' then
    insert into public.sizes (label, sort_order) select v_name, coalesce(max(sort_order), 0) + 1 from public.sizes returning id into v_id;
  elsif p_table = 'colors' then
    insert into public.colors (name, sort_order) select v_name, coalesce(max(sort_order), 0) + 1 from public.colors returning id into v_id;
  elsif p_table = 'packing_items' then
    insert into public.packing_items (name, group_name, per_order) values (v_name, v_name, (p_extra ->> 'per_order')::boolean) returning id into v_id;
  else
    execute format('insert into public.%I (%I) values ($1) returning id', p_table, v_col) into v_id using v_name;
  end if;
  return v_id;
end $$;
revoke all on function public._import_key(text), public._import_ref(text, text, jsonb), public.orders_import_dates() from public, anon, authenticated;

-- one order; raises on any problem, which undoes everything done for it
create function public._import_order(o jsonb, p_new_products uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_date date := (o ->> 'date')::date; v_ref text := btrim(o ->> 'ref'); v_note text;
  v_status text := o ->> 'status'; v_pay text := o ->> 'payment_type'; v_cod text := coalesce(o ->> 'cod', 'none');
  i jsonb; pr jsonb; pk jsonb; v_items jsonb := '[]'::jsonb; v_disp text[] := '{}'; v_notes text[] := '{}';
  v_product uuid; v_variant uuid; v_color uuid; v_size uuid; v_gsm uuid; v_fabric uuid; v_design uuid; v_type uuid; v_psize uuid; v_loc uuid; v_pack uuid;
  v_prints jsonb; v_packing jsonb; v_qty int; v_custom boolean; v_cp public.catalog_products; v_cp_id uuid; v_row jsonb; n int;
  v_artworks jsonb := '{}'::jsonb; v_products jsonb := '{}'::jsonb; v_colors jsonb := '{}'::jsonb; v_new uuid[] := '{}';
  v_extra jsonb := '[]'::jsonb; v_order uuid; v_total bigint; v_return uuid; v_lines jsonb; v_it record;
begin
  if v_date is null then raise exception 'Enter the order date.' using hint = 'user'; end if;

  -- order packing: bought on the order date; its price to the customer is already inside the selling prices
  for pk in select * from jsonb_array_elements(coalesce(o -> 'order_packing', '[]'::jsonb)) loop
    v_pack := public._import_ref('packing_items', pk ->> 'name', '{"per_order": true}');
    insert into public.stock_movements (kind, movement_type, moved_on, quantity, unit_cost_minor, note, packing_item_id)
    values ('packing', 'receipt', v_date, 1, (pk ->> 'cost_minor')::bigint, 'Import ' || v_ref, v_pack);
    v_extra := v_extra || jsonb_build_object('packing_item_id', v_pack, 'quantity', 1);
  end loop;

  for i in select * from jsonb_array_elements(o -> 'items') loop
    v_qty := (i ->> 'quantity')::int;
    if v_qty is null or v_qty < 1 or v_qty > 500 then raise exception 'Quantity must be a whole number from 1 to 500.' using hint = 'user'; end if;
    v_product := public._import_ref('products', i ->> 'product');
    select id into v_variant from public.product_variants where product_id = v_product and lower(btrim(name)) = lower(btrim(i ->> 'variant'));
    if v_variant is null then
      insert into public.product_variants (product_id, name) values (v_product, btrim(i ->> 'variant')) returning id into v_variant;
    end if;
    v_color := public._import_ref('colors', i ->> 'color');
    v_size := public._import_ref('sizes', i ->> 'size');
    -- a category that lists its sizes learns one the sheet shows was sold
    update public.products set size_ids = size_ids || v_size where id = v_product and size_ids <> '{}' and not v_size = any (size_ids);
    v_gsm := public._import_ref('gsm_options', i ->> 'gsm');
    v_fabric := public._import_ref('fabrics', i ->> 'fabric');
    v_colors := v_colors || jsonb_build_object(lower(btrim(i ->> 'color')), v_color);

    v_prints := '[]'::jsonb; v_custom := false;
    for pr in select * from jsonb_array_elements(coalesce(i -> 'prints', '[]'::jsonb)) loop
      select id, print_type_id into v_design, v_type from public.designs
       where lower(btrim(name)) = lower(btrim(pr ->> 'artwork')) and source = (pr ->> 'source')::public.artwork_source order by created_at limit 1;
      if v_design is null then
        v_type := public._import_ref('print_types', pr ->> 'print_type');
        if v_type is null then raise exception 'Give the Print type for the new artwork "%".', pr ->> 'artwork' using hint = 'user'; end if;
        insert into public.designs (name, print_type_id, source) values (btrim(pr ->> 'artwork'), v_type, (pr ->> 'source')::public.artwork_source) returning id into v_design;
      end if;
      v_custom := v_custom or pr ->> 'source' = 'custom';
      v_psize := public._import_ref('print_sizes', pr ->> 'size');
      v_loc := public._import_ref('print_locations', pr ->> 'location');
      v_prints := v_prints || jsonb_build_object('design_id', v_design, 'print_size_id', v_psize, 'print_location_id', v_loc);
      v_artworks := v_artworks || jsonb_build_object(lower(btrim(pr ->> 'artwork')), v_design);
      insert into public.transfer_movements (design_id, print_size_id, movement_type, moved_on, quantity, unit_cost_minor, note)
      values (v_design, v_psize, 'receipt', v_date, v_qty, (pr ->> 'cost_minor')::bigint, 'Import ' || v_ref);
    end loop;

    v_packing := '[]'::jsonb;
    for pk in select * from jsonb_array_elements(coalesce(i -> 'packing', '[]'::jsonb)) loop
      v_pack := public._import_ref('packing_items', pk ->> 'name', '{"per_order": false}');
      v_packing := v_packing || jsonb_build_object('packing_item_id', v_pack, 'quantity', 1);
      insert into public.stock_movements (kind, movement_type, moved_on, quantity, unit_cost_minor, note, packing_item_id)
      values ('packing', 'receipt', v_date, v_qty, (pk ->> 'cost_minor')::bigint, 'Import ' || v_ref, v_pack);
    end loop;

    insert into public.stock_movements (kind, movement_type, moved_on, quantity, unit_cost_minor, note, product_id, variant_id, color_id, gsm_id, fabric_id, size_id)
    values ('blank', 'receipt', v_date, v_qty, (i ->> 'blank_minor')::bigint, 'Import ' || v_ref, v_product, v_variant, v_color, v_gsm, v_fabric, v_size);

    v_cp_id := null;
    if btrim(coalesce(i ->> 'product_name', '')) <> '' then
      v_row := jsonb_build_object('size_ids', jsonb_build_array(v_size), 'gsm_ids', jsonb_build_array(v_gsm), 'fabric_ids', jsonb_build_array(v_fabric), 'price_minor', (i ->> 'price_minor')::bigint);
      select * into v_cp from public.catalog_products where lower(btrim(name)) = lower(btrim(i ->> 'product_name')) and archived_at is null order by created_at limit 1;
      if not found then
        insert into public.catalog_products (name, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, color_ids, gsm_ids, fabric_ids, size_ids, prints, packing, price_minor, price_rows)
        values (btrim(i ->> 'product_name'), v_product, v_variant, v_color, v_gsm, v_fabric, v_size, array[v_color], array[v_gsm], array[v_fabric], array[v_size],
                v_prints, v_packing, (i ->> 'cost_minor')::bigint, jsonb_build_array(v_row))
        returning id into v_cp_id;
        v_new := v_new || v_cp_id;
      else
        if v_cp.variant_id <> v_variant or public._print_places(v_cp.prints) <> public._print_places(v_prints) or public._print_art(v_cp.prints) <> public._print_art(v_prints) then
          raise exception 'Product "%" already has a different type or prints. Give this one another product name.', v_cp.name using hint = 'user';
        end if;
        v_cp_id := v_cp.id;
        if public._row_price(v_cp.price_rows, v_size, v_gsm, v_fabric) is null then
          v_cp.price_rows := v_cp.price_rows || v_row;
        elsif v_cp.id = any (p_new_products || v_new) then
          -- a product made by this import takes the newest price; one that existed before keeps its own
          select jsonb_agg(case when r -> 'size_ids' ? v_size::text and r -> 'gsm_ids' ? v_gsm::text and r -> 'fabric_ids' ? v_fabric::text
                                 and jsonb_array_length(r -> 'size_ids') = 1 and jsonb_array_length(r -> 'gsm_ids') = 1 and jsonb_array_length(r -> 'fabric_ids') = 1
                                then v_row else r end)
            into v_cp.price_rows from jsonb_array_elements(v_cp.price_rows) r;
        end if;
        update public.catalog_products set
          color_ids = (select array_agg(distinct x) from unnest(color_ids || v_color) x),
          size_ids = (select array_agg(distinct x) from unnest(size_ids || v_size) x),
          gsm_ids = (select array_agg(distinct x) from unnest(gsm_ids || v_gsm) x),
          fabric_ids = (select array_agg(distinct x) from unnest(fabric_ids || v_fabric) x),
          price_rows = v_cp.price_rows
         where id = v_cp.id;
      end if;
      v_products := v_products || jsonb_build_object(lower(btrim(i ->> 'product_name')), v_cp_id);
    end if;

    for n in 1 .. v_qty loop
      v_items := v_items || jsonb_build_object('product_id', v_product, 'variant_id', v_variant, 'color_id', v_color, 'gsm_id', v_gsm, 'fabric_id', v_fabric, 'size_id', v_size,
        'prints', v_prints, 'packing', v_packing, 'unit_price_minor', (i ->> 'cost_minor')::bigint, 'final_price_minor', (i ->> 'price_minor')::bigint,
        'margin_type', 'percent', 'catalog_product_id', v_cp_id, 'design_source', case when v_custom then 'custom' else 'in_store' end);
      v_disp := v_disp || coalesce(i ->> 'disposition', '');
      v_notes := v_notes || coalesce(nullif(btrim(i ->> 'return_reason'), ''), 'Imported');
    end loop;
  end loop;

  v_order := public.save_order(null, jsonb_build_object(
    'ordered_date', v_date, 'customer_name', o ->> 'customer_name', 'contact_number', o ->> 'contact_number', 'address', o ->> 'address',
    'extra_contact_numbers', coalesce(o -> 'extra_contacts', '[]'::jsonb),
    'payment_type', v_pay, 'tracking_number', o ->> 'tracking', 'note', o ->> 'note',
    'courier_partner_id', public._import_ref('courier_partners', o ->> 'partner'),
    'courier_lane_id', public._import_ref('courier_lanes', o ->> 'lane'),
    'courier_category_id', public._import_ref('courier_categories', o ->> 'category'),
    'courier_override_minor', coalesce((o ->> 'courier_minor')::bigint, 0), 'courier_reason', 'Imported',
    'extra_packing', v_extra, 'extra_packing_manual_minor', 0,
    'discount_type', o ->> 'discount_type', 'discount_value', o ->> 'discount_value'), v_items);

  perform set_config('app.import_date', (v_date + time '12:00')::text, true);
  if v_pay = 'paid' then perform public.verify_payment(v_order, 'Imported'); end if;
  if v_status = 'in_progress' then
    update public.orders set status = 'in_progress' where id = v_order;
  elsif v_status in ('ready', 'dispatched', 'completed') then
    update public.order_items set status = 'done' where order_id = v_order;
    update public.orders set status = 'ready' where id = v_order;
    if v_status <> 'ready' then
      update public.orders set status = 'dispatched' where id = v_order;
      if v_pay = 'cod' and v_cod <> 'none' then update public.orders set cod_collected_at = (v_date + time '12:00') where id = v_order; end if;
      if v_status = 'completed' then update public.orders set status = 'completed' where id = v_order; end if;
    end if;
  end if;
  select order_total_minor into v_total from public.orders where id = v_order;
  if v_pay = 'cod' and v_cod = 'received' then
    perform public.record_cod_remittance(array[v_order], 'Imported', v_date, v_total, null, gen_random_uuid());
  end if;

  if o -> 'return' is not null and o -> 'return' <> 'null'::jsonb then
    if o -> 'return' ->> 'kind' = 'failed_delivery' then perform public.set_delivery(v_order, 'failed', o -> 'return' ->> 'reason'); end if;
    v_return := public.open_return(v_order, (o -> 'return' ->> 'kind')::public.return_kind, o -> 'return' ->> 'reason',
      (select array_agg(id) from public.order_items where order_id = v_order and v_disp[line_no] <> ''), gen_random_uuid());
    select jsonb_agg(jsonb_build_object('line_id', l.id, 'disposition', v_disp[oi.line_no], 'note', v_notes[oi.line_no])) into v_lines
      from public.return_lines l join public.order_items oi on oi.id = l.order_item_id where l.return_id = v_return;
    perform public.receive_return(v_return, v_lines, v_date);
    if coalesce((o -> 'return' ->> 'refund_minor')::bigint, 0) > 0 then
      perform public.record_refund(v_order, v_return, (o -> 'return' ->> 'refund_minor')::bigint, 'Imported', v_date, null, gen_random_uuid());
    end if;
  end if;
  perform set_config('app.import_date', '', true);

  insert into public.imported_orders (ref, order_id) values (v_ref, v_order);
  return jsonb_build_object('ref', v_ref, 'result', 'saved', 'total_minor', v_total,
    'order_no', (select display_id from public.orders where id = v_order),
    'artworks', v_artworks, 'products', v_products, 'colors', v_colors, 'new_products', to_jsonb(v_new));
end $$;
revoke all on function public._import_order(jsonb, uuid[]) from public, anon, authenticated;

create function public.import_orders(p_orders jsonb, p_dry_run boolean, p_new_products uuid[] default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o jsonb; r jsonb; v_out jsonb := '[]'::jsonb; v_new uuid[] := coalesce(p_new_products, '{}'); v_seq jsonb; v_msg text; v_done text;
begin
  if not public.is_admin() then raise exception 'Only an administrator can import orders.' using errcode = '42501', hint = 'user'; end if;
  if jsonb_typeof(p_orders) <> 'array' or jsonb_array_length(p_orders) not between 1 and 200 then
    raise exception 'Import from 1 to 200 orders at a time.' using errcode = '23514', hint = 'user';
  end if;
  if p_dry_run then
    -- nobody else may take a number while the preview runs, because the numbers are handed back afterwards
    lock table public.orders in exclusive mode;
    select jsonb_object_agg(s, jsonb_build_object('v', v, 'c', c)) into v_seq from (
      select 'order_number_seq' as s, last_value as v, is_called as c from public.order_number_seq
      union all select 'return_number_seq', last_value, is_called from public.return_number_seq
      union all select 'refund_number_seq', last_value, is_called from public.refund_number_seq
      union all select 'remittance_number_seq', last_value, is_called from public.remittance_number_seq) x;
  end if;

  begin
    for o in select x.value from jsonb_array_elements(p_orders) with ordinality x(value, n) order by x.value ->> 'date', x.n loop
      select d.display_id into v_done from public.imported_orders m join public.orders d on d.id = m.order_id where m.ref = btrim(o ->> 'ref');
      if found then
        v_out := v_out || jsonb_build_object('ref', btrim(o ->> 'ref'), 'result', 'skipped', 'order_no', v_done);
        continue;
      end if;
      begin
        r := public._import_order(o, v_new);
        v_new := v_new || array(select jsonb_array_elements_text(r -> 'new_products'))::uuid[];
        v_out := v_out || r;
      exception when others then
        get stacked diagnostics v_msg = message_text;
        perform set_config('app.import_date', '', true);
        perform set_config('app.track_write', 'off', true);
        v_out := v_out || jsonb_build_object('ref', btrim(o ->> 'ref'), 'result', 'failed', 'error', v_msg);
      end;
    end loop;
    if p_dry_run then raise exception using errcode = 'IMPRT', message = 'dry run'; end if;
  exception when sqlstate 'IMPRT' then null;      -- undoes the whole preview; v_out keeps what happened
  end;

  if p_dry_run then
    perform setval(('public.' || key)::regclass, (value ->> 'v')::bigint, (value ->> 'c')::boolean) from jsonb_each(v_seq);
  end if;
  return jsonb_build_object('orders', v_out, 'new_products', to_jsonb(v_new));
end $$;
revoke all on function public.import_orders(jsonb, boolean, uuid[]) from public, anon;
grant execute on function public.import_orders(jsonb, boolean, uuid[]) to authenticated, service_role;
