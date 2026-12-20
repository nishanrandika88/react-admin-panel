-- Order lines the way the shop really works.
--
--   A line is ONE garment taken from blank stock (type, colour, GSM, fabric, size) plus a LIST of prints.
--   Each print = an artwork (design) + a print size + a place on the garment (location).
--   Prints are bought from print suppliers per artwork and print size ("artwork 1: 2 x A3, 1 x A2"), so print stock is
--   counted per artwork + print size. Nothing is made in advance.
--
--   Stock use (all through reservations: held when the order is saved, used up when it is dispatched):
--     blank garment  : 1 per line
--     print transfer : 1 per print on the line, per artwork + size
--     packing        : per line (line packing) and per order (extra packing)
--
-- Removed as unwanted: pre-made products (sellable products / SKUs), recipes, and "Print work" stock counted by print type.

-- ================================================================ remove pre-made products and recipes
-- Ledger only: receipts and adjustments. Using stock for orders is a reservation (held at save, used up at dispatch).
create or replace view public.stock_levels with (security_invoker = true) as
select stock_key, (array_agg(kind))[1] as kind, (array_agg(product_id))[1] as product_id, (array_agg(variant_id))[1] as variant_id,
       (array_agg(color_id))[1] as color_id, (array_agg(gsm_id))[1] as gsm_id, (array_agg(fabric_id))[1] as fabric_id, (array_agg(size_id))[1] as size_id,
       (array_agg(print_type_id))[1] as print_type_id, (array_agg(print_size_id))[1] as print_size_id, (array_agg(packing_item_id))[1] as packing_item_id,
       coalesce(sum(quantity) filter (where movement_type = 'receipt'), 0)::numeric as received,
       coalesce(sum(quantity) filter (where movement_type = 'adjustment'), 0)::numeric as adjusted,
       0::numeric as used,
       coalesce(sum(quantity), 0)::numeric as on_hand
  from public.stock_movements group by stock_key;

drop trigger order_items_a0_variant on public.order_items;
drop function public.order_items_variant_fill();
drop function public._desired_reservations(uuid);
alter table public.stock_reservations drop constraint stock_reservations_recipe_line_id_fkey;
alter table public.order_items drop column sellable_variant_id, drop column recipe_id, drop column sku_snapshot, drop column product_name_snapshot;
drop function public.save_recipe_lines(uuid, jsonb);
drop function public.activate_recipe(uuid);
drop table public.recipe_lines;
drop table public.recipes;
drop function public.recipes_before_write();

-- pictures belong to artworks only
delete from public.product_images where design_id is null;
alter table public.product_images drop column sellable_product_id, drop column sellable_variant_id;
alter table public.product_images alter column design_id set not null;
alter table public.product_images drop constraint product_images_storage_path_check;
alter table public.product_images add constraint product_images_storage_path_check
  check (storage_path ~ '^design/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$');
drop policy product_images_obj_insert on storage.objects;
create policy product_images_obj_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_active_user()
    and name ~ '^design/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$');

create or replace function public.product_images_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_n int; v_next int;
begin
  if tg_op = 'INSERT' then
    if split_part(new.storage_path, '/', 1) <> 'design' or split_part(new.storage_path, '/', 2) <> new.design_id::text then
      raise exception 'That file does not belong to this item.' using errcode = '23514', hint = 'user';
    end if;
    select count(*), coalesce(max(sort_order), -1) + 1 into v_n, v_next from public.product_images
     where archived_at is null and design_id = new.design_id;
    if v_n >= 12 then raise exception 'An artwork can have up to 12 images. Remove one first.' using errcode = '23514', hint = 'user'; end if;
    new.sort_order := v_next;
    new.is_cover := (v_n = 0);                   -- the first image is the cover until staff pick another
    new.archived_at := null; new.created_by := auth.uid();
  else
    if new.storage_path <> old.storage_path or new.design_id is distinct from old.design_id
       or new.mime_type <> old.mime_type or new.size_bytes <> old.size_bytes then
      raise exception 'An image''s file and owner cannot change. Upload a new image instead.' using errcode = '23514', hint = 'user';
    end if;
    if new.archived_at is not null then new.is_cover := false; end if;
    if old.archived_at is not null and new.archived_at is null then raise exception 'A removed image cannot be restored. Upload it again.' using errcode = '23514', hint = 'user'; end if;
  end if;
  return new;
end $$;
create or replace function public.set_cover_image(p_image uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.product_images;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select * into r from public.product_images where id = p_image and archived_at is null;
  if not found then raise exception 'That image no longer exists.' using errcode = 'P0002', hint = 'user'; end if;
  perform set_config('app.actor_id', auth.uid()::text, true);
  update public.product_images set is_cover = false where is_cover and design_id = r.design_id;
  update public.product_images set is_cover = true where id = p_image;
end $$;
create or replace function public.reorder_images(p_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_owners int;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select count(distinct design_id) into v_owners from public.product_images where id = any (p_ids) and archived_at is null;
  if v_owners > 1 then raise exception 'Those images belong to different items.' using errcode = '23514', hint = 'user'; end if;
  perform set_config('app.actor_id', auth.uid()::text, true);
  update public.product_images i set sort_order = o.pos - 1
    from unnest(p_ids) with ordinality as o(id, pos) where i.id = o.id and i.archived_at is null;
end $$;
grant insert (design_id, storage_path, mime_type, size_bytes, kind, alt_text) on public.product_images to authenticated;

drop table public.sellable_variants;
drop table public.sellable_products;
drop function public.sellable_variants_before_write();
drop function public.sellable_products_before_write();
drop sequence public.sku_number_seq;

-- ================================================================ no more "Print work" stock
alter table public.stock_movements add constraint stock_no_print_work check (kind <> 'print') not valid;

-- ================================================================ prints on an order line
alter table public.order_items add column prints jsonb not null default '[]'::jsonb check (jsonb_typeof(prints) = 'array');

alter table public.order_items drop constraint order_items_shape;
alter table public.order_items add constraint order_items_shape check (
  (style_id is not null and audience is not null and color_id is not null and size_label is not null and product_id is null)
  or (product_id is not null and variant_id is not null and size_id is not null and color_id is not null and gsm_id is not null
      and fabric_id is not null and tshirt_price_minor is not null and print_price_minor is not null
      and packaging_price_minor is not null and style_id is null));

-- comparable form of the chosen prints (artwork, size, place only)
create function public._prints_key(j jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_array(x ->> 'design_id', x ->> 'print_size_id', x ->> 'print_location_id')
                            order by x ->> 'print_location_id'), '[]'::jsonb)
    from jsonb_array_elements(coalesce(j, '[]'::jsonb)) x
$$;

create or replace function public.order_items_pricing() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ins boolean := tg_op = 'INSERT';
  v_t bigint; v_p bigint := 0; v_k bigint := 0; v_snap jsonb := '[]'::jsonb; v_prints jsonb := '[]'::jsonb;
  v_missing text[] := '{}'; v_unpriced int := 0; v_manual boolean := false; l jsonb; p jsonb; v_it record; v_qty int; v_seen uuid[] := '{}';
  v_d record; v_price bigint; v_locs uuid[] := '{}'; v_first_type uuid;
begin
  if new.product_id is null then return new; end if;          -- legacy item: price_minor stays as it was entered then
  if not ins and new.status = 'cancelled' then return new; end if;

  -- inputs unchanged: keep the snapshot exactly as saved
  if not ins and (new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id,
                  new.tshirt_manual_minor, new.print_manual_minor, new.packaging_manual_minor)
       is not distinct from (old.variant_id, old.color_id, old.gsm_id, old.fabric_id, old.size_id,
                  old.tshirt_manual_minor, old.print_manual_minor, old.packaging_manual_minor)
     and public._packing_key(new.packing) = public._packing_key(old.packing)
     and public._prints_key(new.prints) = public._prints_key(old.prints) then
    new.packing := old.packing; new.prints := old.prints; new.manual_reason := old.manual_reason;
    return new;
  end if;

  -- chosen values must exist and be active (checked only for what changed)
  if ins or new.product_id is distinct from old.product_id then perform public._assert_active('products', new.product_id, 'category'); end if;
  if ins or new.variant_id is distinct from old.variant_id then perform public._assert_active('product_variants', new.variant_id, 'type'); end if;
  if ins or new.size_id is distinct from old.size_id then perform public._assert_active('sizes', new.size_id, 'size'); end if;
  if ins or new.color_id is distinct from old.color_id then perform public._assert_active('colors', new.color_id, 'colour'); end if;
  if ins or new.gsm_id is distinct from old.gsm_id then perform public._assert_active('gsm_options', new.gsm_id, 'GSM'); end if;
  if ins or new.fabric_id is distinct from old.fabric_id then perform public._assert_active('fabrics', new.fabric_id, 'fabric'); end if;
  if new.category_id is not null and (ins or new.category_id is distinct from old.category_id) then perform public._assert_active('categories', new.category_id, 'audience'); end if;
  if new.importer_id is not null and (ins or new.importer_id is distinct from old.importer_id) then perform public._assert_active('importers', new.importer_id, 'importer'); end if;

  -- the choices must belong together (clear messages instead of a bare foreign-key error)
  if not exists (select 1 from public.product_variants where id = new.variant_id and product_id = new.product_id) then
    raise exception 'That type does not belong to the chosen category.' using errcode = '23514', hint = 'user';
  end if;
  if not exists (select 1 from public.sizes where id = new.size_id and variant_id = new.variant_id) then
    raise exception 'That size does not belong to the chosen type.' using errcode = '23514', hint = 'user';
  end if;

  -- t-shirt
  select price_minor into v_t from public.tshirt_prices
   where variant_id = new.variant_id and color_id = new.color_id and gsm_id = new.gsm_id and fabric_id = new.fabric_id and size_id = new.size_id and archived_at is null;
  if v_t is null then
    if new.tshirt_manual_minor is null then
      raise exception 'No t-shirt price is set for this type, colour, GSM, fabric and size. Enter a manual price with a reason, or ask an admin to add the price.' using errcode = '23514', hint = 'user';
    end if;
    v_t := new.tshirt_manual_minor; v_manual := true;
  elsif new.tshirt_manual_minor is not null then
    raise exception 'A catalog price now exists for this t-shirt, so a manual price is not allowed. Reload the order.' using errcode = '23514', hint = 'user';
  end if;

  -- prints: any number, each an artwork + print size + place on the garment
  if jsonb_typeof(coalesce(new.prints, '[]'::jsonb)) <> 'array' then raise exception 'Prints must be a list.' using errcode = '22023'; end if;
  if jsonb_array_length(coalesce(new.prints, '[]'::jsonb)) > 12 then raise exception 'A line can have up to 12 prints.' using errcode = '23514', hint = 'user'; end if;
  for p in select * from jsonb_array_elements(coalesce(new.prints, '[]'::jsonb)) loop
    if nullif(p ->> 'design_id', '') is null then raise exception 'Choose the artwork for every print.' using errcode = '23514', hint = 'user'; end if;
    if nullif(p ->> 'print_size_id', '') is null then raise exception 'Choose the print size for every print.' using errcode = '23514', hint = 'user'; end if;
    if nullif(p ->> 'print_location_id', '') is null then raise exception 'Choose where every print goes on the garment.' using errcode = '23514', hint = 'user'; end if;
    select d.id, d.name, d.print_type_id, d.archived_at into v_d from public.designs d where d.id = (p ->> 'design_id')::uuid;
    if not found then raise exception 'That artwork does not exist.' using errcode = '23503', hint = 'user'; end if;
    if v_d.print_type_id is null then
      raise exception 'Artwork "%" has no print technique yet. Set it on the Artworks page first.', v_d.name using errcode = '23514', hint = 'user';
    end if;
    if v_d.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.prints) o where o ->> 'design_id' = p ->> 'design_id')) then
      raise exception 'Artwork "%" is deactivated.', v_d.name using errcode = '23514', hint = 'user';
    end if;
    if not exists (select 1 from public.print_sizes where id = (p ->> 'print_size_id')::uuid and print_type_id = v_d.print_type_id) then
      raise exception 'That print size does not belong to the print technique of artwork "%".', v_d.name using errcode = '23514', hint = 'user';
    end if;
    if not exists (select 1 from public.print_locations where id = (p ->> 'print_location_id')::uuid and print_size_id = (p ->> 'print_size_id')::uuid) then
      raise exception 'That location is not available for this print size.' using errcode = '23514', hint = 'user';
    end if;
    if (p ->> 'print_location_id')::uuid = any (v_locs) then
      raise exception 'Two prints cannot go in the same place on one garment.' using errcode = '23514', hint = 'user';
    end if;
    v_locs := v_locs || (p ->> 'print_location_id')::uuid;
    if v_first_type is null then v_first_type := v_d.print_type_id; end if;
    select price_minor into v_price from public.print_prices
     where print_type_id = v_d.print_type_id and print_size_id = (p ->> 'print_size_id')::uuid and archived_at is null;
    if v_price is null then v_unpriced := v_unpriced + 1; else v_p := v_p + v_price; end if;
    v_prints := v_prints || jsonb_build_object('design_id', v_d.id, 'design_name', v_d.name, 'print_type_id', v_d.print_type_id,
                  'print_size_id', (p ->> 'print_size_id')::uuid, 'print_location_id', (p ->> 'print_location_id')::uuid, 'unit_price_minor', v_price);
  end loop;
  if v_unpriced > 0 then
    if new.print_manual_minor is null then
      raise exception 'No print price is set for % of the prints. Enter a manual print price with a reason, or ask an admin to add the price.', v_unpriced using errcode = '23514', hint = 'user';
    end if;
    v_p := new.print_manual_minor; v_manual := true;
  elsif new.print_manual_minor is not null then
    raise exception 'Every print has a price, so a manual print price is not allowed.' using errcode = '23514', hint = 'user';
  end if;
  new.prints := v_prints;
  new.print_type_id := v_first_type; new.print_size_id := null; new.print_location_id := null;   -- summary only; the list above is the truth

  -- packaging: sum of unit price x quantity, from the packing items' current prices (snapshotted below)
  if jsonb_typeof(coalesce(new.packing, '[]'::jsonb)) <> 'array' then raise exception 'Packing must be a list.' using errcode = '22023'; end if;
  for l in select * from jsonb_array_elements(coalesce(new.packing, '[]'::jsonb)) loop
    v_qty := (l ->> 'quantity')::int;
    if v_qty is null or v_qty < 1 or v_qty > 1000 then raise exception 'Each packing quantity must be a whole number from 1 to 1000.' using errcode = '23514', hint = 'user'; end if;
    select id, name, unit_price_minor, archived_at into v_it from public.packing_items where id = (l ->> 'packing_item_id')::uuid;
    if not found then raise exception 'That packing item does not exist.' using errcode = '23503', hint = 'user'; end if;
    if v_it.id = any (v_seen) then raise exception 'Each packing item can be listed once.' using errcode = '23514', hint = 'user'; end if;
    v_seen := v_seen || v_it.id;
    if v_it.archived_at is not null and (ins or not exists (select 1 from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text)) then
      raise exception 'The packing item "%" is deactivated.', v_it.name using errcode = '23514', hint = 'user';
    end if;
    -- a line already saved on this item keeps its snapshotted price even if the item's price changed since
    if not ins and exists (select 1 from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text and (o ->> 'quantity')::int = v_qty) then
      select jsonb_build_object('packing_item_id', v_it.id, 'name', o ->> 'name', 'quantity', v_qty, 'unit_price_minor', o -> 'unit_price_minor') into l
        from jsonb_array_elements(old.packing) o where o ->> 'packing_item_id' = v_it.id::text;
    else
      l := jsonb_build_object('packing_item_id', v_it.id, 'name', v_it.name, 'quantity', v_qty, 'unit_price_minor', v_it.unit_price_minor);
    end if;
    v_snap := v_snap || l;
    if l -> 'unit_price_minor' = 'null'::jsonb then v_missing := v_missing || v_it.name::text;
    else v_k := v_k + (l ->> 'unit_price_minor')::bigint * v_qty; end if;
  end loop;
  if array_length(v_missing, 1) > 0 then
    if new.packaging_manual_minor is null then
      raise exception 'No unit price is set for: %. Enter a manual packaging price with a reason, or ask an admin to add the price.', array_to_string(v_missing, ', ') using errcode = '23514', hint = 'user';
    end if;
    v_k := new.packaging_manual_minor; v_manual := true;
  elsif new.packaging_manual_minor is not null then
    raise exception 'Every packing item has a price, so a manual packaging price is not allowed.' using errcode = '23514', hint = 'user';
  end if;

  if v_manual and char_length(btrim(coalesce(new.manual_reason, ''))) = 0 then
    raise exception 'Enter a reason for the manual price.' using errcode = '23514', hint = 'user';
  end if;
  new.manual_reason := case when v_manual then btrim(new.manual_reason) else null end;
  new.tshirt_price_minor := v_t; new.print_price_minor := v_p; new.packaging_price_minor := v_k; new.packing := v_snap;
  new.price_minor := v_t + v_p + v_k;
  return new;
end $$;

-- ================================================================ stock
-- What an order needs: one blank per line, one transfer per print (per artwork + size), packing per line and per order.
create function public._desired_reservations(p_order uuid)
returns table (order_item_id uuid, recipe_line_id uuid, kind text, stock_key text, scope text, quantity int)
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
  select item_id, null::uuid, kind, skey, item_id::text || ':' || skey, qty from per_item
  union all
  select null::uuid, null::uuid, 'packing', public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid),
         'order:' || public.stock_key('packing', null, null, null, null, null, null, null, (l ->> 'packing_item_id')::uuid), (l ->> 'quantity')::int
    from public.orders o, jsonb_array_elements(o.extra_packing) l
   where o.id = p_order and o.status <> 'cancelled'
$$;
revoke all on function public._desired_reservations(uuid) from public, anon, authenticated;

-- ================================================================ save_order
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
                                      prints, packing, tshirt_manual_minor, print_manual_minor, packaging_manual_minor,
                                      manual_reason, design_option, design_id, design_source)
      values (v_id, nullif(i ->> 'category_id', '')::uuid, (i ->> 'product_id')::uuid, (i ->> 'variant_id')::uuid, (i ->> 'color_id')::uuid,
              (i ->> 'gsm_id')::uuid, (i ->> 'fabric_id')::uuid, nullif(i ->> 'importer_id', '')::uuid, (i ->> 'size_id')::uuid,
              coalesce(i -> 'prints', '[]'::jsonb), coalesce(i -> 'packing', '[]'::jsonb), nullif(i ->> 'tshirt_manual_minor', '')::bigint,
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
        prints = coalesce(i -> 'prints', '[]'::jsonb),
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

revoke all on function public._prints_key(jsonb) from public, anon, authenticated;
grant execute on function public._prints_key(jsonb) to service_role;
revoke all on function public.save_order(uuid, jsonb, jsonb, timestamptz) from public, anon;
grant execute on function public.save_order(uuid, jsonb, jsonb, timestamptz) to authenticated, service_role;

-- clients write the list of prints; the summary columns are filled in by the pricing trigger
revoke insert (print_type_id, print_size_id, print_location_id) on public.order_items from authenticated;
revoke update (print_type_id, print_size_id, print_location_id) on public.order_items from authenticated;
grant insert (prints) on public.order_items to authenticated;
grant update (prints) on public.order_items to authenticated;
