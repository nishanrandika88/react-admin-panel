-- Each category says which sizes it uses and whether it needs GSM and fabric, so the system is not only for t-shirts.

alter table public.products
  add column size_ids     uuid[]  not null default '{}',       -- empty = every size
  add column needs_gsm    boolean not null default true,
  add column needs_fabric boolean not null default true;

-- GSM and fabric stay part of every stock line, price and item. A category that has none uses this one "N/A" entry,
-- which the screens choose by themselves and never show.
alter table public.gsm_options add column is_none boolean not null default false;
alter table public.fabrics     add column is_none boolean not null default false;
update public.gsm_options set is_none = true, archived_at = null where lower(btrim(label)) = 'n/a';
update public.fabrics     set is_none = true, archived_at = null where lower(btrim(name)) = 'n/a';
insert into public.gsm_options (label, is_none) select 'N/A', true where not exists (select 1 from public.gsm_options where is_none);
insert into public.fabrics (name, is_none)     select 'N/A', true where not exists (select 1 from public.fabrics where is_none);

-- the automatic product name leaves out what the category does not have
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
  select left(concat_ws(' · ', v.name, c.name, s.label, case when g.is_none then null else g.label || ' GSM' end, case when f.is_none then null else f.name end,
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
