-- Print sizes no longer belong to a print type: like sizes and print locations they are one shared list.
-- Rows with the same name (an A4 for each technique) are merged into one and every reference is repointed.

alter table public.print_prices       drop constraint print_prices_print_size_id_print_type_id_fkey,      add foreign key (print_size_id) references public.print_sizes (id);
alter table public.order_items        drop constraint order_items_print_size_id_print_type_id_fkey,       add foreign key (print_size_id) references public.print_sizes (id);
alter table public.stock_movements    drop constraint stock_movements_print_size_id_print_type_id_fkey,   add foreign key (print_size_id) references public.print_sizes (id);

do $$
declare m record; r record;
begin
  create temp table _merge on commit drop as
    select id as old_id, keep_id from (
      select id, first_value(id) over (partition by lower(btrim(name)) order by archived_at nulls first, created_at, sort_order, id) as keep_id from public.print_sizes) s
     where id <> keep_id;

  -- every place an id can sit: id columns, stored text keys and the prints lists. The audit history is left as it was.
  create temp table _cols on commit drop as
    select c.table_name, c.column_name, c.data_type from information_schema.columns c
      join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
     where c.table_schema = 'public' and c.table_name not in ('audit_log', 'print_sizes') and c.is_generated = 'NEVER'
       and (c.column_name = 'print_size_id' or c.data_type in ('text', 'jsonb'));

  for r in select distinct table_name from _cols loop execute format('alter table public.%I disable trigger user', r.table_name); end loop;
  for m in select * from _merge loop
    for r in select * from _cols loop
      if r.column_name = 'print_size_id' then
        execute format('update public.%I set %I = $1 where %I = $2', r.table_name, r.column_name, r.column_name) using m.keep_id, m.old_id;
      else
        execute format('update public.%I set %I = replace(%I::text, $1, $2)::%s where %I::text like ''%%'' || $1 || ''%%''', r.table_name, r.column_name, r.column_name, r.data_type, r.column_name)
          using m.old_id::text, m.keep_id::text;
      end if;
    end loop;
  end loop;
  delete from public.print_sizes where id in (select old_id from _merge);
  for r in select distinct table_name from _cols loop execute format('alter table public.%I enable trigger user', r.table_name); end loop;
end $$;

drop trigger print_sizes_guard on public.print_sizes;
drop function public.print_sizes_guard();
alter table public.print_sizes drop constraint print_sizes_id_print_type_id_key, drop constraint print_sizes_print_type_id_fkey;
drop index public.print_sizes_name_uq;
alter table public.print_sizes drop column print_type_id;
create unique index print_sizes_name_uq on public.print_sizes (lower(btrim(name)));

CREATE OR REPLACE FUNCTION public._check_purchasable(p_kind text, p_variant uuid, p_color uuid, p_gsm uuid, p_fabric uuid, p_size uuid, p_design uuid, p_print_size uuid, p_packing uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_kind = 'blank' then
    perform public._assert_active('product_variants', p_variant, 'product type'); perform public._assert_active('colors', p_color, 'colour');
    perform public._assert_active('gsm_options', p_gsm, 'GSM'); perform public._assert_active('fabrics', p_fabric, 'fabric'); perform public._assert_active('sizes', p_size, 'size');
  elsif p_kind = 'transfer' then
    perform public._assert_active('designs', p_design, 'design'); perform public._assert_active('print_sizes', p_print_size, 'print size');
  elsif p_kind = 'packing' then
    perform public._assert_active('packing_items', p_packing, 'packing item');
  else raise exception 'Choose what kind of item this is.' using errcode = '23514', hint = 'user'; end if;
end $function$
;

CREATE OR REPLACE FUNCTION public.transfer_movements_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_today date;
begin
  new.created_by := auth.uid(); new.created_at := now();
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  if new.moved_on > v_today then raise exception 'The date cannot be in the future.' using errcode = '23514', hint = 'user'; end if;
  perform public._assert_active('designs', new.design_id, 'design');
  perform public._assert_active('print_sizes', new.print_size_id, 'print size');
  if new.supplier_id is not null then perform public._assert_active('suppliers', new.supplier_id, 'supplier'); end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.order_items_pricing()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ins boolean := tg_op = 'INSERT';
  v_snap jsonb := '[]'::jsonb; v_prints jsonb := '[]'::jsonb; l jsonb; p jsonb; v_it record; v_qty int; v_seen uuid[] := '{}';
  v_d record; v_locs uuid[] := '{}'; v_first_type uuid; v_same_config boolean := false; v_same_packing boolean := false;
  v_cost jsonb; v_cp public.catalog_products; v_order_margin numeric; s record;
begin
  if new.product_id is null then return new; end if;          -- legacy item: price_minor stays as it was entered then
  if not ins and new.status = 'cancelled' then return new; end if;

  if not ins then
    v_same_config := (new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id)
                       is not distinct from (old.variant_id, old.color_id, old.gsm_id, old.fabric_id, old.size_id)
                     and public._prints_key(new.prints) = public._prints_key(old.prints);
    v_same_packing := public._packing_key(new.packing) = public._packing_key(old.packing);
  end if;

  if v_same_config then
    new.prints := old.prints;
  else
    if ins or new.product_id is distinct from old.product_id then perform public._assert_active('products', new.product_id, 'category'); end if;
    if ins or new.variant_id is distinct from old.variant_id then perform public._assert_active('product_variants', new.variant_id, 'type'); end if;
    if ins or new.size_id is distinct from old.size_id then perform public._assert_active('sizes', new.size_id, 'size'); end if;
    if ins or new.color_id is distinct from old.color_id then perform public._assert_active('colors', new.color_id, 'colour'); end if;
    if ins or new.gsm_id is distinct from old.gsm_id then perform public._assert_active('gsm_options', new.gsm_id, 'GSM'); end if;
    if ins or new.fabric_id is distinct from old.fabric_id then perform public._assert_active('fabrics', new.fabric_id, 'fabric'); end if;
    if not exists (select 1 from public.product_variants where id = new.variant_id and product_id = new.product_id) then
      raise exception 'That type does not belong to the chosen category.' using errcode = '23514', hint = 'user';
    end if;

    if jsonb_typeof(coalesce(new.prints, '[]'::jsonb)) <> 'array' then raise exception 'Prints must be a list.' using errcode = '22023'; end if;
    if jsonb_array_length(coalesce(new.prints, '[]'::jsonb)) > 12 then raise exception 'A line can have up to 12 prints.' using errcode = '23514', hint = 'user'; end if;
    for p in select * from jsonb_array_elements(coalesce(new.prints, '[]'::jsonb)) loop
      if nullif(p ->> 'design_id', '') is null then raise exception 'Choose the artwork for every print.' using errcode = '23514', hint = 'user'; end if;
      if nullif(p ->> 'print_size_id', '') is null then raise exception 'Choose the print size for every print.' using errcode = '23514', hint = 'user'; end if;
      if not exists (select 1 from public.print_sizes where id = (p ->> 'print_size_id')::uuid) then
        raise exception 'That print size does not exist.' using errcode = '23503', hint = 'user';
      end if;
      if nullif(p ->> 'print_location_id', '') is null then raise exception 'Choose where every print goes on the garment.' using errcode = '23514', hint = 'user'; end if;
      select d.id, d.name, d.print_type_id, d.archived_at into v_d from public.designs d where d.id = (p ->> 'design_id')::uuid;
      if not found then raise exception 'That artwork does not exist.' using errcode = '23503', hint = 'user'; end if;
      if v_d.print_type_id is null then
        raise exception 'Artwork "%" has no print technique yet. Set it on the Artworks page first.', v_d.name using errcode = '23514', hint = 'user';
      end if;
      if v_d.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.prints) o where o ->> 'design_id' = p ->> 'design_id')) then
        raise exception 'Artwork "%" is deactivated.', v_d.name using errcode = '23514', hint = 'user';
      end if;
      if not exists (select 1 from public.print_locations where id = (p ->> 'print_location_id')::uuid) then
        raise exception 'That print location does not exist.' using errcode = '23503', hint = 'user';
      end if;
      if (p ->> 'print_location_id')::uuid = any (v_locs) then
        raise exception 'Two prints cannot go in the same place on one garment.' using errcode = '23514', hint = 'user';
      end if;
      v_locs := v_locs || (p ->> 'print_location_id')::uuid;
      v_first_type := coalesce(v_first_type, v_d.print_type_id);
      v_prints := v_prints || jsonb_build_object('design_id', v_d.id, 'design_name', v_d.name, 'print_type_id', v_d.print_type_id,
                    'print_size_id', (p ->> 'print_size_id')::uuid, 'print_location_id', (p ->> 'print_location_id')::uuid);
    end loop;
    new.prints := v_prints;
    new.print_type_id := v_first_type; new.print_size_id := null; new.print_location_id := null;   -- summary only; the list is the truth
  end if;
  if new.category_id is not null and (ins or new.category_id is distinct from old.category_id) then perform public._assert_active('categories', new.category_id, 'audience'); end if;
  if new.importer_id is not null and (ins or new.importer_id is distinct from old.importer_id) then perform public._assert_active('importers', new.importer_id, 'importer'); end if;

  -- packing is a list of what goes with the item; it never changes the price
  if v_same_packing then
    new.packing := old.packing;
  else
    if jsonb_typeof(coalesce(new.packing, '[]'::jsonb)) <> 'array' then raise exception 'Packing must be a list.' using errcode = '22023'; end if;
    for l in select * from jsonb_array_elements(coalesce(new.packing, '[]'::jsonb)) loop
      v_qty := (l ->> 'quantity')::int;
      if v_qty is null or v_qty < 1 or v_qty > 1000 then raise exception 'Each packing quantity must be a whole number from 1 to 1000.' using errcode = '23514', hint = 'user'; end if;
      select id, name, archived_at into v_it from public.packing_items where id = (l ->> 'packing_item_id')::uuid;
      if not found then raise exception 'That packing item does not exist.' using errcode = '23503', hint = 'user'; end if;
      if v_it.id = any (v_seen) then raise exception 'Each packing item can be listed once.' using errcode = '23514', hint = 'user'; end if;
      v_seen := v_seen || v_it.id;
      if v_it.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text)) then
        raise exception 'The packing item "%" is deactivated.', v_it.name using errcode = '23514', hint = 'user';
      end if;
      v_snap := v_snap || jsonb_build_object('packing_item_id', v_it.id, 'name', v_it.name, 'quantity', v_qty);
    end loop;
    new.packing := v_snap;
  end if;

  if not v_same_config or not v_same_packing then
    v_cost := public.component_cost(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints, new.packing);
    new.cost_minor := (v_cost ->> 'total_minor')::bigint;
  end if;

  -- a catalogue link only holds while the garment and prints still match that product
  if new.catalog_product_id is not null then
    select * into v_cp from public.catalog_products where id = new.catalog_product_id;
    if not found or v_cp.match_key <> public._config_key(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints) then
      new.catalog_product_id := null; v_cp := null;
    end if;
  end if;

  if new.unit_price_minor is null then
    if v_cp.id is not null then new.unit_price_minor := v_cp.price_minor;
    elsif jsonb_array_length(v_cost -> 'missing') > 0 then
      raise exception 'No purchase cost is recorded for %. Enter the item price.',
        (select string_agg(x, ', ') from jsonb_array_elements_text(v_cost -> 'missing') x) using errcode = '23514', hint = 'user';
    else new.unit_price_minor := new.cost_minor; end if;
  end if;

  select margin_percent into v_order_margin from public.orders where id = new.order_id;
  if v_order_margin > 0 then                       -- saved before item margins: the margin is on the order
    new.margin_type := 'amount'; new.margin_value := 0;
  elsif new.margin_type is null or new.margin_value is null then
    if v_cp.id is not null and v_cp.margin_type is not null then
      new.margin_type := v_cp.margin_type; new.margin_value := v_cp.margin_value;
    else
      select margin_type, margin_percent, margin_amount_minor into s from public.app_settings;
      new.margin_type := s.margin_type;
      new.margin_value := case s.margin_type when 'amount' then s.margin_amount_minor else s.margin_percent end;
    end if;
  end if;
  if new.margin_type = 'percent' and new.margin_value > 1000 then
    raise exception 'A percentage margin can be at most 1000.' using errcode = '23514', hint = 'user';
  end if;

  new.tshirt_price_minor := null; new.print_price_minor := null; new.packaging_price_minor := null;
  new.tshirt_manual_minor := null; new.print_manual_minor := null; new.packaging_manual_minor := null; new.manual_reason := null;
  new.price_minor := new.unit_price_minor + public._margin_minor(new.unit_price_minor, new.margin_type, new.margin_value);
  return new;
end $function$
;
