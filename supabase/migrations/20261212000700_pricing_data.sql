-- Part 2b: suppliers' packing items, courier rate table, price tables, global margin.
-- All prices are admin-entered integer minor units. Nothing here is seeded with a price except the one domestic
-- courier example the business owner gave. Air rates and every product/print/packing price start empty.

-- ---------------------------------------------------------------- global margin
alter table public.app_settings
  add column margin_percent numeric(6,2) not null default 30 check (margin_percent >= 0 and margin_percent <= 1000);
grant update (margin_percent) on public.app_settings to authenticated;   -- row policy already limits updates to admins

-- ---------------------------------------------------------------- courier
do $$
declare t text;
begin
  foreach t in array array['courier_partners','courier_lanes','courier_categories']
  loop
    execute format($f$create table public.%I (
      id          uuid primary key default gen_random_uuid(),
      name        text not null check (char_length(btrim(name)) between 1 and 80),
      sort_order  int  not null default 0,
      archived_at timestamptz,
      created_by  uuid references public.profiles (id) default auth.uid(),
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now()
    )$f$, t);
    execute format('create unique index %I on public.%I (lower(btrim(name)))', t || '_name_uq', t);
  end loop;
end $$;

-- One row per partner + lane + category. A missing row, or a null price, means "no rate set": the app must say so, never guess.
create table public.courier_rates (
  id                  uuid primary key default gen_random_uuid(),
  partner_id          uuid not null references public.courier_partners (id),
  lane_id             uuid not null references public.courier_lanes (id),
  category_id         uuid not null references public.courier_categories (id),
  first_kg_minor      bigint check (first_kg_minor between 0 and 10000000000),
  additional_kg_minor bigint check (additional_kg_minor between 0 and 10000000000),
  note                text check (char_length(note) <= 200),
  archived_at         timestamptz,
  created_by          uuid references public.profiles (id) default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (partner_id, lane_id, category_id)
);
create index courier_rates_lane_idx on public.courier_rates (lane_id);
create index courier_rates_category_idx on public.courier_rates (category_id);

-- ---------------------------------------------------------------- packing items
create table public.packing_items (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (char_length(btrim(name)) between 1 and 80),
  supplier_id      uuid references public.suppliers (id),
  unit_price_minor bigint check (unit_price_minor between 0 and 10000000000),   -- null = not set yet
  stock_qty        int not null default 0 check (stock_qty >= 0),               -- edited by an admin; every change is audited
  sort_order       int not null default 0,
  archived_at      timestamptz,
  created_by       uuid references public.profiles (id) default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index packing_items_name_uq on public.packing_items (lower(btrim(name)));
create index packing_items_supplier_idx on public.packing_items (supplier_id);

-- ---------------------------------------------------------------- price tables
-- T-shirt price key: product + type + colour + GSM + fabric + size (category and importer are NOT part of the key).
create table public.tshirt_prices (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null,
  variant_id  uuid not null,
  color_id    uuid not null references public.colors (id),
  gsm_id      uuid not null references public.gsm_options (id),
  fabric_id   uuid not null references public.fabrics (id),
  size_id     uuid not null,
  price_minor bigint not null check (price_minor between 0 and 10000000000),
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (variant_id, product_id) references public.product_variants (id, product_id),
  foreign key (size_id, variant_id) references public.sizes (id, variant_id)
);
create unique index tshirt_prices_key_uq on public.tshirt_prices (variant_id, color_id, gsm_id, fabric_id, size_id) where archived_at is null;
create index tshirt_prices_color_idx on public.tshirt_prices (color_id);
create index tshirt_prices_gsm_idx on public.tshirt_prices (gsm_id);
create index tshirt_prices_fabric_idx on public.tshirt_prices (fabric_id);
create index tshirt_prices_size_idx on public.tshirt_prices (size_id);

-- Print price key: print type + print size. Location does not affect price. "No print" is always 0 and has no rows.
create table public.print_prices (
  id            uuid primary key default gen_random_uuid(),
  print_type_id uuid not null,
  print_size_id uuid not null,
  price_minor   bigint not null check (price_minor between 0 and 10000000000),
  archived_at   timestamptz,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (print_size_id, print_type_id) references public.print_sizes (id, print_type_id)
);
create unique index print_prices_key_uq on public.print_prices (print_type_id, print_size_id) where archived_at is null;

-- ---------------------------------------------------------------- triggers + RLS (staff read, admin write, no delete)
do $$
declare t text;
begin
  foreach t in array array['courier_partners','courier_lanes','courier_categories','courier_rates','packing_items','tshirt_prices','print_prices']
  loop
    execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', t || '_updated_at', t);
    execute format('create trigger %I after insert or update on public.%I for each row execute function public.audit_row()', t || '_audit', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_active_user())', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.is_admin())', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.is_admin()) with check (public.is_admin())', t || '_update', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- seed (owner-listed values only)
insert into public.courier_partners (name, sort_order) values ('FADAR', 1);
insert into public.courier_lanes (name, sort_order) values ('domestic', 1), ('air', 2);
insert into public.courier_categories (name, sort_order) values ('Colombo 1-15', 1), ('suburbs', 2), ('outstation', 3), ('remote area', 4);

-- The owner gave one domestic example: first kg Rs 400, additional kg Rs 100. It is entered for each domestic category
-- as a starting point and flagged in the note; confirm or edit per category. Air has no rows (no rates provided).
insert into public.courier_rates (partner_id, lane_id, category_id, first_kg_minor, additional_kg_minor, note)
select p.id, l.id, c.id, 40000, 10000, 'Owner example (Rs 400 / Rs 100); confirm per category'
  from public.courier_partners p, public.courier_lanes l, public.courier_categories c
 where p.name = 'FADAR' and l.name = 'domestic';

-- Packing items with the opening stock the owner listed. Supplier and unit price were not given: left empty.
insert into public.packing_items (name, stock_qty, sort_order)
values ('cloth tag', 2, 1), ('tag code', 10, 2), ('ziplock bag', 50, 3), ('courier bag', 20, 4);
