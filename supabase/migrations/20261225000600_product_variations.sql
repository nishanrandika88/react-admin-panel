-- One saved product offers many variations: ticked colours, sizes, GSMs and fabrics, with price rows.
-- variant_id + prints (size and place) describe the design; color_id / size_id / gsm_id / fabric_id are now the default choice.
alter table public.catalog_products
  add column color_ids uuid[] not null default '{}',
  add column size_ids uuid[] not null default '{}',
  add column gsm_ids uuid[] not null default '{}',
  add column fabric_ids uuid[] not null default '{}',
  add column price_rows jsonb not null default '[]'::jsonb check (jsonb_typeof(price_rows) = 'array'),
  add column color_images jsonb not null default '{}'::jsonb check (jsonb_typeof(color_images) = 'object');

drop trigger catalog_products_biu on public.catalog_products;
drop index public.catalog_products_match_uq;
alter table public.catalog_products disable trigger user;
update public.catalog_products set color_ids = array[color_id], size_ids = array[size_id], gsm_ids = array[gsm_id], fabric_ids = array[fabric_id],
  price_rows = case when final_price_minor is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
    'size_ids', jsonb_build_array(size_id), 'gsm_ids', jsonb_build_array(gsm_id), 'fabric_ids', jsonb_build_array(fabric_id), 'price_minor', final_price_minor)) end;
alter table public.catalog_products enable trigger user;

-- where the prints are and how big they are
create function public._print_places(p_prints jsonb) returns text language sql immutable set search_path = '' as $$
  select coalesce(string_agg((x ->> 'print_size_id') || '@' || (x ->> 'print_location_id'), ',' order by x ->> 'print_location_id'), '')
    from jsonb_array_elements(coalesce(p_prints, '[]'::jsonb)) x
$$;
-- which artwork is at each place; '' when none is set
create function public._print_art(p_prints jsonb) returns text language sql immutable set search_path = '' as $$
  select coalesce(string_agg((x ->> 'print_location_id') || '=' || (x ->> 'design_id'), ',' order by x ->> 'print_location_id')
           filter (where nullif(x ->> 'design_id', '') is not null), '')
    from jsonb_array_elements(coalesce(p_prints, '[]'::jsonb)) x
$$;
create function public._product_covers(p public.catalog_products, p_variant uuid, p_color uuid, p_gsm uuid, p_fabric uuid, p_size uuid, p_prints jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select p.variant_id = p_variant and p_color = any (p.color_ids) and p_size = any (p.size_ids) and p_gsm = any (p.gsm_ids) and p_fabric = any (p.fabric_ids)
         and public._print_places(p.prints) = public._print_places(p_prints)
$$;
create function public._row_price(p_rows jsonb, p_size uuid, p_gsm uuid, p_fabric uuid) returns bigint language sql immutable set search_path = '' as $$
  select (r ->> 'price_minor')::bigint from jsonb_array_elements(p_rows) r
   where r -> 'size_ids' ? p_size::text and r -> 'gsm_ids' ? p_gsm::text and r -> 'fabric_ids' ? p_fabric::text limit 1
$$;

create or replace function public.catalog_products_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p jsonb; r jsonb; o jsonb; v_places text[] := '{}'; i int; j int;
begin
  if not exists (select 1 from public.product_variants where id = new.variant_id and product_id = new.product_id) then
    raise exception 'That type does not belong to the chosen category.' using errcode = '23514', hint = 'user';
  end if;
  if cardinality(new.color_ids) = 0 then new.color_ids := array[new.color_id]; end if;
  if cardinality(new.size_ids) = 0 then new.size_ids := array[new.size_id]; end if;
  if cardinality(new.gsm_ids) = 0 then new.gsm_ids := array[new.gsm_id]; end if;
  if cardinality(new.fabric_ids) = 0 then new.fabric_ids := array[new.fabric_id]; end if;
  if not (new.color_id = any (new.color_ids) and new.size_id = any (new.size_ids) and new.gsm_id = any (new.gsm_ids) and new.fabric_id = any (new.fabric_ids)) then
    raise exception 'The default choice must be one of the ticked options.' using errcode = '23514', hint = 'user';
  end if;
  if exists (select 1 from unnest(new.color_ids) x where not exists (select 1 from public.colors where id = x))
     or exists (select 1 from unnest(new.size_ids) x where not exists (select 1 from public.sizes where id = x))
     or exists (select 1 from unnest(new.gsm_ids) x where not exists (select 1 from public.gsm_options where id = x))
     or exists (select 1 from unnest(new.fabric_ids) x where not exists (select 1 from public.fabrics where id = x)) then
    raise exception 'One of the ticked options no longer exists.' using errcode = '23503', hint = 'user';
  end if;

  for p in select * from jsonb_array_elements(new.prints) loop
    if not exists (select 1 from public.print_sizes where id = nullif(p ->> 'print_size_id', '')::uuid) then
      raise exception 'Choose the print size for every print.' using errcode = '23514', hint = 'user'; end if;
    if not exists (select 1 from public.print_locations where id = nullif(p ->> 'print_location_id', '')::uuid) then
      raise exception 'Choose where every print goes on the garment.' using errcode = '23514', hint = 'user'; end if;
    if nullif(p ->> 'design_id', '') is not null and not exists (select 1 from public.designs where id = (p ->> 'design_id')::uuid) then
      raise exception 'That artwork does not exist.' using errcode = '23503', hint = 'user'; end if;
    if (p ->> 'print_location_id') = any (v_places) then
      raise exception 'Two prints cannot go in the same place on one garment.' using errcode = '23514', hint = 'user'; end if;
    v_places := v_places || (p ->> 'print_location_id');
  end loop;

  for i in 0 .. jsonb_array_length(new.price_rows) - 1 loop
    r := new.price_rows -> i;
    if coalesce(jsonb_array_length(r -> 'size_ids'), 0) = 0 or coalesce(jsonb_array_length(r -> 'gsm_ids'), 0) = 0 or coalesce(jsonb_array_length(r -> 'fabric_ids'), 0) = 0 then
      raise exception 'Every price row needs at least one size, GSM and fabric.' using errcode = '23514', hint = 'user'; end if;
    if coalesce((r ->> 'price_minor')::bigint, -1) not between 0 and 10000000000 then
      raise exception 'Every price row needs a price of 0 or more.' using errcode = '23514', hint = 'user'; end if;
    if exists (select 1 from jsonb_array_elements_text(r -> 'size_ids') x where not x::uuid = any (new.size_ids))
       or exists (select 1 from jsonb_array_elements_text(r -> 'gsm_ids') x where not x::uuid = any (new.gsm_ids))
       or exists (select 1 from jsonb_array_elements_text(r -> 'fabric_ids') x where not x::uuid = any (new.fabric_ids)) then
      raise exception 'A price row uses an option that is not ticked on the product.' using errcode = '23514', hint = 'user'; end if;
    for j in 0 .. i - 1 loop
      o := new.price_rows -> j;
      if exists (select 1 from jsonb_array_elements_text(r -> 'size_ids') x where o -> 'size_ids' ? x)
         and exists (select 1 from jsonb_array_elements_text(r -> 'gsm_ids') x where o -> 'gsm_ids' ? x)
         and exists (select 1 from jsonb_array_elements_text(r -> 'fabric_ids') x where o -> 'fabric_ids' ? x) then
        raise exception 'Price rows % and % both give a price for the same size, GSM and fabric.', j + 1, i + 1 using errcode = '23514', hint = 'user';
      end if;
    end loop;
  end loop;

  -- pictures of colours that are no longer offered are dropped
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into new.color_images
    from jsonb_each_text(new.color_images) e where e.key = any (new.color_ids::text[]);
  if exists (select 1 from jsonb_each_text(new.color_images) e where e.value !~ '^catalog/[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|webp)$') then
    raise exception 'That picture path is not allowed.' using errcode = '23514';
  end if;

  if new.archived_at is null and exists (
      select 1 from public.catalog_products c where c.archived_at is null and c.id <> new.id and c.variant_id = new.variant_id
         and public._print_places(c.prints) = public._print_places(new.prints) and public._print_art(c.prints) = public._print_art(new.prints)
         and c.color_ids && new.color_ids and c.size_ids && new.size_ids and c.gsm_ids && new.gsm_ids and c.fabric_ids && new.fabric_ids) then
    raise exception 'A product with this design already exists for some of these options.' using errcode = '23505', hint = 'user';
  end if;
  if tg_op = 'INSERT' then new.created_by := auth.uid(); end if;
  return new;
end $$;

alter table public.catalog_products drop column match_key, drop column final_price_minor;
create trigger catalog_products_biu before insert or update on public.catalog_products for each row execute function public.catalog_products_before_write();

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

  -- a catalogue link only holds while the item is one of the variations the product offers
  if new.catalog_product_id is not null then
    select * into v_cp from public.catalog_products where id = new.catalog_product_id;
    if not found or not public._product_covers(v_cp, new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints) then
      new.catalog_product_id := null; v_cp := null;
    end if;
  end if;

  -- the product's price row for this size, GSM and fabric, unless a total or a margin was given
  if v_cp.id is not null and new.final_price_minor is null and new.margin_value is null then
    new.final_price_minor := public._row_price(v_cp.price_rows, new.size_id, new.gsm_id, new.fabric_id);
  end if;

  if new.unit_price_minor is null then
    if jsonb_array_length(coalesce(v_cost, public.component_cost(new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.prints, new.packing)) -> 'missing') = 0 then
      new.unit_price_minor := new.cost_minor;
    elsif v_cp.id is not null then new.unit_price_minor := v_cp.price_minor;
    else
      raise exception 'No purchase cost is recorded for %. Enter the item price.',
        (select string_agg(x, ', ') from jsonb_array_elements_text(v_cost -> 'missing') x) using errcode = '23514', hint = 'user';
    end if;
  end if;

  select margin_percent into v_order_margin from public.orders where id = new.order_id;
  if v_order_margin > 0 then                       -- saved before item margins: the margin is on the order
    new.margin_type := 'amount'; new.margin_value := 0; new.final_price_minor := null;
  elsif new.margin_type is null or (new.margin_value is null and new.final_price_minor is null) then
    if v_cp.id is not null and v_cp.margin_type is not null then
      new.margin_type := v_cp.margin_type; new.margin_value := v_cp.margin_value;
    else
      select margin_type, margin_percent, margin_amount_minor into s from public.app_settings;
      new.margin_type := s.margin_type;
      new.margin_value := case s.margin_type when 'amount' then s.margin_amount_minor else s.margin_percent end;
    end if;
  end if;
  -- a typed item total is kept exactly; the margin is whatever it leaves over the cost
  if new.final_price_minor is not null then
    if new.final_price_minor < new.unit_price_minor then
      raise exception 'The item total cannot be below the item cost.' using errcode = '23514', hint = 'user';
    end if;
    if new.margin_type = 'percent' and new.unit_price_minor > 0
       and (new.final_price_minor - new.unit_price_minor) <= new.unit_price_minor * 10 then
      new.margin_value := round((new.final_price_minor - new.unit_price_minor) * 100.0 / new.unit_price_minor, 2);
    else
      new.margin_type := 'amount'; new.margin_value := new.final_price_minor - new.unit_price_minor;
    end if;
  end if;
  if new.margin_type = 'percent' and new.margin_value > 1000 then
    raise exception 'A percentage margin can be at most 1000.' using errcode = '23514', hint = 'user';
  end if;

  new.tshirt_price_minor := null; new.print_price_minor := null; new.packaging_price_minor := null;
  new.tshirt_manual_minor := null; new.print_manual_minor := null; new.packaging_manual_minor := null; new.manual_reason := null;
  new.price_minor := coalesce(new.final_price_minor, new.unit_price_minor + public._margin_minor(new.unit_price_minor, new.margin_type, new.margin_value));
  return new;
end $function$;

create or replace function public.save_item_as_product(p_item uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare i public.order_items; v_id uuid; v_name text; v_no_margin boolean;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select * into i from public.order_items where id = p_item and product_id is not null;
  if not found then return null; end if;
  select c.id into v_id from public.catalog_products c
   where c.archived_at is null and public._product_covers(c, i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id, i.prints)
     and public._print_art(c.prints) in ('', public._print_art(i.prints))
   order by (public._print_art(c.prints) <> '') desc limit 1;
  if found then return v_id; end if;
  select left(concat_ws(' · ', v.name, c.name, s.label, g.label || ' GSM', f.name,
                case jsonb_array_length(i.prints) when 0 then 'plain' when 1 then '1 print' else jsonb_array_length(i.prints) || ' prints' end), 160) into v_name
    from public.product_variants v, public.colors c, public.sizes s, public.gsm_options g, public.fabrics f
   where v.id = i.variant_id and c.id = i.color_id and s.id = i.size_id and g.id = i.gsm_id and f.id = i.fabric_id;
  v_no_margin := i.margin_type = 'amount' and i.margin_value = 0 and (select margin_percent from public.orders where id = i.order_id) > 0;
  insert into public.catalog_products (name, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, prints, packing, price_minor, price_rows, margin_type, margin_value)
  values (v_name, i.product_id, i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id,
          (select coalesce(jsonb_agg(jsonb_build_object('print_size_id', x ->> 'print_size_id', 'print_location_id', x ->> 'print_location_id', 'design_id', x ->> 'design_id')), '[]'::jsonb) from jsonb_array_elements(i.prints) x),
          (select coalesce(jsonb_agg(jsonb_build_object('packing_item_id', x ->> 'packing_item_id', 'quantity', (x ->> 'quantity')::int)), '[]'::jsonb) from jsonb_array_elements(i.packing) x),
          i.unit_price_minor,
          case when i.final_price_minor is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
            'size_ids', jsonb_build_array(i.size_id), 'gsm_ids', jsonb_build_array(i.gsm_id), 'fabric_ids', jsonb_build_array(i.fabric_id), 'price_minor', i.final_price_minor)) end,
          case when v_no_margin then null else i.margin_type end, case when v_no_margin then null else i.margin_value end)
  returning id into v_id;
  return v_id;
end $$;

drop function public._config_key(uuid, uuid, uuid, uuid, uuid, jsonb);

revoke all on function public._print_places(jsonb), public._print_art(jsonb), public._row_price(jsonb, uuid, uuid, uuid),
  public._product_covers(public.catalog_products, uuid, uuid, uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function public._print_places(jsonb), public._print_art(jsonb), public._row_price(jsonb, uuid, uuid, uuid),
  public._product_covers(public.catalog_products, uuid, uuid, uuid, uuid, uuid, jsonb) to authenticated, service_role;
