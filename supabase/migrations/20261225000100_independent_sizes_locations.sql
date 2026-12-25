-- Sizes no longer belong to a garment type, and print locations no longer belong to a print size.
-- Each is one shared list. Rows that had the same label / name are merged into one and every reference is repointed.
-- Measurements stay per type (an oversize M and a regular M measure differently), so they are now keyed type + size + measurement.

alter table public.stock_movements    drop constraint stock_movements_size_id_variant_id_fkey,    add foreign key (size_id) references public.sizes (id);
alter table public.tshirt_prices      drop constraint tshirt_prices_size_id_variant_id_fkey,      add foreign key (size_id) references public.sizes (id);
alter table public.purchase_lines     drop constraint purchase_lines_size_id_variant_id_fkey,     add foreign key (size_id) references public.sizes (id);
alter table public.order_items        drop constraint order_items_size_id_variant_id_fkey,        add foreign key (size_id) references public.sizes (id);
alter table public.supplier_items     drop constraint supplier_items_size_id_variant_id_fkey,     add foreign key (size_id) references public.sizes (id);
alter table public.finished_movements drop constraint finished_movements_size_id_variant_id_fkey, add foreign key (size_id) references public.sizes (id);
alter table public.measurements       drop constraint measurements_size_id_variant_id_fkey,       add foreign key (size_id) references public.sizes (id),
                                      add foreign key (variant_id) references public.product_variants (id);
alter table public.measurements       drop constraint measurements_size_id_type_id_key, add unique (variant_id, size_id, type_id);
alter table public.order_items        drop constraint order_items_print_location_id_print_size_id_fkey,
                                      add foreign key (print_location_id) references public.print_locations (id);

do $$
declare t text; m record; tables text[] := array['stock_movements','tshirt_prices','purchase_lines','order_items','supplier_items','finished_movements','measurements','stock_alerts','stock_reservations','return_lines','transfer_movements','sizes','print_locations'];
begin
  foreach t in array tables loop execute format('alter table public.%I disable trigger user', t); end loop;

  create temp table _merge on commit drop as
    select id as old_id, keep_id, 'size'::text as what from (
      select id, first_value(id) over (partition by lower(btrim(label)) order by archived_at nulls first, created_at, id) as keep_id from public.sizes) s where id <> keep_id
    union all
    select id, keep_id, 'location' from (
      select id, first_value(id) over (partition by lower(btrim(name)) order by archived_at nulls first, created_at, id) as keep_id from public.print_locations) l where id <> keep_id;

  for m in select * from _merge loop
    if m.what = 'size' then
      foreach t in array array['stock_movements','tshirt_prices','purchase_lines','order_items','supplier_items','finished_movements','measurements'] loop
        execute format('update public.%I set size_id = $1 where size_id = $2', t) using m.keep_id, m.old_id;
      end loop;
    else
      update public.order_items set print_location_id = m.keep_id where print_location_id = m.old_id;
    end if;
    -- ids also live inside stored text keys and the prints lists (generated stock_key columns follow by themselves)
    update public.stock_alerts set stock_key = replace(stock_key, m.old_id::text, m.keep_id::text) where stock_key like '%' || m.old_id || '%';
    update public.stock_reservations set stock_key = replace(stock_key, m.old_id::text, m.keep_id::text), scope = replace(scope, m.old_id::text, m.keep_id::text)
     where stock_key like '%' || m.old_id || '%';
    update public.return_lines set stock_key = replace(stock_key, m.old_id::text, m.keep_id::text) where stock_key like '%' || m.old_id || '%';
    update public.finished_movements set stock_key = replace(stock_key, m.old_id::text, m.keep_id::text), prints = replace(prints::text, m.old_id::text, m.keep_id::text)::jsonb
     where stock_key like '%' || m.old_id || '%';
    update public.order_items set ready_made_key = replace(ready_made_key, m.old_id::text, m.keep_id::text), prints = replace(prints::text, m.old_id::text, m.keep_id::text)::jsonb
     where ready_made_key like '%' || m.old_id || '%' or prints::text like '%' || m.old_id || '%';
  end loop;

  delete from public.sizes where id in (select old_id from _merge where what = 'size');
  delete from public.print_locations where id in (select old_id from _merge where what = 'location');

  -- one sensible order for the shared size list
  with ranked as (
    select id, row_number() over (order by coalesce(array_position(array['XXS','XS','S','M','L','XL','2XL','XXL','3XL','XXXL','4XL','5XL'], upper(btrim(label))), 100), sort_order, label) as n
      from public.sizes)
  update public.sizes s set sort_order = r.n from ranked r where r.id = s.id;

  foreach t in array tables loop execute format('alter table public.%I enable trigger user', t); end loop;
end $$;

alter table public.sizes drop constraint sizes_variant_id_product_id_fkey, drop constraint sizes_id_variant_id_key;
drop index public.sizes_label_uq;
alter table public.sizes drop column variant_id, drop column product_id;
create unique index sizes_label_uq on public.sizes (lower(btrim(label)));

alter table public.print_locations drop constraint print_locations_id_size_uq, drop constraint print_locations_print_size_id_fkey;
drop index public.print_locations_name_uq;
alter table public.print_locations drop column print_size_id;
create unique index print_locations_name_uq on public.print_locations (lower(btrim(name)));
