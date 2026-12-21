-- Artworks are either ours (in-house) or brought by a customer (custom). Custom artworks can be linked to the customer.
create type public.artwork_source as enum ('in_house', 'custom');

alter table public.designs
  add column source      public.artwork_source not null default 'in_house',
  add column customer_id uuid references public.customers (id),
  add constraint designs_custom_customer_ck check (source = 'custom' or customer_id is null);
create index designs_customer_idx on public.designs (customer_id) where customer_id is not null;

-- Our own artworks keep unique names; customers may each have a design called "Logo".
drop index public.designs_name_uq;
create unique index designs_name_uq on public.designs (lower(btrim(name))) where source = 'in_house';

-- Anyone who takes orders can add an artwork from the order form. Changing or deactivating stays admin-only.
drop policy designs_insert on public.designs;
create policy designs_insert on public.designs for insert to authenticated with check (public.is_active_user());
revoke insert on public.designs from authenticated;
grant insert (name, description, print_type_id, source, customer_id) on public.designs to authenticated;

