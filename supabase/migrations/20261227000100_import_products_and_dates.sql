-- Import: the system decides which catalogue product a row belongs to and names it, and an imported order is created on
-- the date in the sheet.

create function public.orders_import_created() returns trigger
language plpgsql set search_path = '' as $$
declare v_at timestamptz := nullif(current_setting('app.import_date', true), '')::timestamptz;
begin
  if v_at is not null then new.created_at := v_at; end if;
  return new;
end $$;
create trigger orders_z_import_created before insert on public.orders for each row execute function public.orders_import_created();

-- "Tokyo - Oversize T-shirt", "Plain Regular Polo"
create function public._import_product_name(p_variant uuid, p_prints jsonb) returns text
language sql stable security definer set search_path = '' as $$
  with kind as (select upper(left(v.name, 1)) || substr(v.name, 2) || ' ' || p.name as label
                  from public.product_variants v join public.products p on p.id = v.product_id where v.id = p_variant),
       art as (select string_agg(d.name, ' & ' order by x.n) as label
                 from jsonb_array_elements(p_prints) with ordinality x(p, n) join public.designs d on d.id = (x.p ->> 'design_id')::uuid)
  select left(coalesce(art.label || ' - ', 'Plain ') || kind.label, 150) from kind, art
$$;
revoke all on function public.orders_import_created(), public._import_product_name(uuid, jsonb) from public, anon, authenticated;

-- as before, with the product chosen by design and the order created on its date
create or replace function public._import_order(o jsonb, p_new_products uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_date date := (o ->> 'date')::date; v_ref text := btrim(o ->> 'ref'); v_note text;
  v_status text := o ->> 'status'; v_pay text := o ->> 'payment_type'; v_cod text := coalesce(o ->> 'cod', 'none');
  i jsonb; pr jsonb; pk jsonb; v_items jsonb := '[]'::jsonb; v_disp text[] := '{}'; v_notes text[] := '{}';
  v_product uuid; v_variant uuid; v_color uuid; v_size uuid; v_gsm uuid; v_fabric uuid; v_design uuid; v_type uuid; v_psize uuid; v_loc uuid; v_pack uuid;
  v_prints jsonb; v_packing jsonb; v_qty int; v_custom boolean; v_cp public.catalog_products; v_cp_id uuid; v_row jsonb; n int; v_name text; v_base text; v_sizes uuid[];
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

    -- the product is the design: the same type with the same artwork in the same places and sizes. Its variations are
    -- the colours, sizes, GSMs and fabrics that were sold. The sheet's own product name is not used.
    v_row := jsonb_build_object('size_ids', jsonb_build_array(v_size), 'gsm_ids', jsonb_build_array(v_gsm), 'fabric_ids', jsonb_build_array(v_fabric), 'price_minor', (i ->> 'price_minor')::bigint);
    select * into v_cp from public.catalog_products c
     where c.archived_at is null and c.variant_id = v_variant
       and public._print_places(c.prints) = public._print_places(v_prints) and public._print_art(c.prints) = public._print_art(v_prints)
     order by (v_color = any (c.color_ids) and v_size = any (c.size_ids) and v_gsm = any (c.gsm_ids) and v_fabric = any (c.fabric_ids)) desc, c.created_at, c.id limit 1;
    if not found then
      v_base := public._import_product_name(v_variant, v_prints);
      v_name := v_base;
      if exists (select 1 from public.catalog_products where lower(btrim(name)) = lower(v_name) and archived_at is null) then
        -- the same artwork printed in another size or place: say which
        v_base := left(concat_ws(' - ', v_base, (select string_agg(z.name || ' ' || l.name, ' & ' order by x.n)
            from jsonb_array_elements(v_prints) with ordinality x(p, n)
            join public.print_sizes z on z.id = (x.p ->> 'print_size_id')::uuid
            join public.print_locations l on l.id = (x.p ->> 'print_location_id')::uuid)), 150);
        v_name := v_base; n := 1;
        while exists (select 1 from public.catalog_products where lower(btrim(name)) = lower(v_name) and archived_at is null) loop
          n := n + 1; v_name := v_base || ' (' || n || ')';
        end loop;
      end if;
      insert into public.catalog_products (name, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, color_ids, gsm_ids, fabric_ids, size_ids, prints, packing, price_minor, price_rows)
      values (v_name, v_product, v_variant, v_color, v_gsm, v_fabric, v_size, array[v_color], array[v_gsm], array[v_fabric], array[v_size],
              v_prints, v_packing, (i ->> 'cost_minor')::bigint, jsonb_build_array(v_row))
      returning id into v_cp_id;
      v_new := v_new || v_cp_id;
    else
      v_cp_id := v_cp.id; v_name := v_cp.name;
      if public._row_price(v_cp.price_rows, v_size, v_gsm, v_fabric) is null then
        v_cp.price_rows := v_cp.price_rows || v_row;
      elsif v_cp.id = any (p_new_products || v_new) then
        -- a product made by this import takes the newest price; one that existed before keeps its own
        select jsonb_agg(case when r -> 'size_ids' ? v_size::text and r -> 'gsm_ids' ? v_gsm::text and r -> 'fabric_ids' ? v_fabric::text
                               and jsonb_array_length(r -> 'size_ids') = 1 and jsonb_array_length(r -> 'gsm_ids') = 1 and jsonb_array_length(r -> 'fabric_ids') = 1
                              then v_row else r end)
          into v_cp.price_rows from jsonb_array_elements(v_cp.price_rows) r;
      end if;
      begin
        update public.catalog_products set
          color_ids = (select array_agg(distinct x) from unnest(color_ids || v_color) x),
          size_ids = (select array_agg(distinct x) from unnest(size_ids || v_size) x),
          gsm_ids = (select array_agg(distinct x) from unnest(gsm_ids || v_gsm) x),
          fabric_ids = (select array_agg(distinct x) from unnest(fabric_ids || v_fabric) x),
          price_rows = v_cp.price_rows
         where id = v_cp.id;
      exception when unique_violation then null;      -- another product of this design already offers the choice
      end;
    end if;
    v_products := v_products || jsonb_build_object(i ->> 'row', jsonb_build_object('id', v_cp_id, 'name', v_name, 'new', v_cp_id = any (p_new_products || v_new)));

    for n in 1 .. v_qty loop
      v_items := v_items || jsonb_build_object('product_id', v_product, 'variant_id', v_variant, 'color_id', v_color, 'gsm_id', v_gsm, 'fabric_id', v_fabric, 'size_id', v_size,
        'prints', v_prints, 'packing', v_packing, 'unit_price_minor', (i ->> 'cost_minor')::bigint, 'final_price_minor', (i ->> 'price_minor')::bigint,
        'margin_type', 'percent', 'catalog_product_id', v_cp_id, 'design_source', case when v_custom then 'custom' else 'in_store' end);
      v_disp := v_disp || coalesce(i ->> 'disposition', '');
      v_notes := v_notes || coalesce(nullif(btrim(i ->> 'return_reason'), ''), 'Imported');
    end loop;
  end loop;

  -- the order is created, completed and delivered on its own date
  perform set_config('app.import_date', (v_date + time '12:00')::text, true);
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
