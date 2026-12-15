-- Part 2a: admin-managed reference data. Additive: nothing the order code reads is touched.
-- Naming: the brief's "product" = products, the brief's "product type" (oversize/regular/raglan) = product_variants
-- (the name product_types is taken by the legacy catalog; the UI still says "Product type").
-- Staff read, admin write, nobody deletes (archived_at = deactivated; archived rows stay valid for history).
-- Only the lists given by the business owner are seeded. No prices are seeded.

-- ---------------------------------------------------------------- plain lookup lists
do $$
declare t text;
begin
  foreach t in array array['categories','products','gsm_options','fabrics','materials','importers','measurement_types','print_types','suppliers']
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
alter table public.gsm_options rename column name to label;          -- "190", "220", "230", "mix"
alter index public.gsm_options_name_uq rename to gsm_options_label_uq;
alter table public.print_types add column is_none boolean not null default false;   -- "No print": price is fixed at 0
alter table public.suppliers
  add column supplies_products boolean not null default false,
  add column supplies_prints   boolean not null default false,
  add column supplies_packing  boolean not null default false,
  add column notes text check (char_length(notes) <= 500);

-- ---------------------------------------------------------------- products > product types (variants)
create table public.product_variants (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references public.products (id),
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  sort_order  int  not null default 0,
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, product_id)
);
create unique index product_variants_name_uq on public.product_variants (product_id, lower(btrim(name)));

-- ---------------------------------------------------------------- fabric composition (percentages sum to 100)
create table public.fabric_compositions (
  id          uuid primary key default gen_random_uuid(),
  fabric_id   uuid not null references public.fabrics (id),
  material_id uuid not null references public.materials (id),
  percent     numeric(5,2) not null check (percent > 0 and percent <= 100),
  archived_at timestamptz,              -- replaced lines are archived, never deleted
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index fabric_compositions_live_uq on public.fabric_compositions (fabric_id, material_id) where archived_at is null;

create function public.check_composition_sum() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_fabric uuid := coalesce(new.fabric_id, old.fabric_id); v_n int; v_sum numeric;
begin
  select count(*), coalesce(sum(percent), 0) into v_n, v_sum
    from public.fabric_compositions where fabric_id = v_fabric and archived_at is null;
  if v_n > 0 and v_sum <> 100 then
    raise exception 'Fabric composition must add up to 100%% (it adds up to %).', v_sum using errcode = '23514', hint = 'user';
  end if;
  return null;
end $$;
create constraint trigger fabric_compositions_sum after insert or update on public.fabric_compositions
  deferrable initially deferred for each row execute function public.check_composition_sum();

-- Replace a fabric's composition atomically. The only write path for compositions (admin only).
create function public.save_fabric_composition(p_fabric uuid, p_lines jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare l jsonb; v_sum numeric := 0; v_seen uuid[] := '{}'; v_mat uuid; v_pct numeric;
begin
  if not public.is_admin() then raise exception 'Only an admin can change fabric composition.' using errcode = '42501'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one material.' using errcode = '23514', hint = 'user';
  end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    v_mat := (l ->> 'material_id')::uuid; v_pct := (l ->> 'percent')::numeric;
    if v_pct is null or v_pct <= 0 or v_pct > 100 then
      raise exception 'Each percentage must be more than 0 and at most 100.' using errcode = '23514', hint = 'user';
    end if;
    if v_mat = any (v_seen) then
      raise exception 'Each material can appear only once.' using errcode = '23514', hint = 'user';
    end if;
    v_seen := v_seen || v_mat; v_sum := v_sum + v_pct;
  end loop;
  if v_sum <> 100 then
    raise exception 'Fabric composition must add up to 100%% (it adds up to %).', v_sum using errcode = '23514', hint = 'user';
  end if;
  if not exists (select 1 from public.fabrics where id = p_fabric) then raise exception 'Fabric not found.' using errcode = 'P0002'; end if;
  update public.fabric_compositions set archived_at = now() where fabric_id = p_fabric and archived_at is null;
  insert into public.fabric_compositions (fabric_id, material_id, percent)
  select p_fabric, (x ->> 'material_id')::uuid, (x ->> 'percent')::numeric from jsonb_array_elements(p_lines) x;
end $$;
revoke all on function public.save_fabric_composition(uuid, jsonb) from public, anon;
grant execute on function public.save_fabric_composition(uuid, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------- sizes and measurements (inches)
create table public.sizes (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null,
  variant_id  uuid not null,
  label       text not null check (char_length(btrim(label)) between 1 and 12),
  sort_order  int  not null default 0,
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (variant_id, product_id) references public.product_variants (id, product_id),
  unique (id, variant_id)
);
create unique index sizes_label_uq on public.sizes (variant_id, lower(btrim(label)));

create table public.measurements (
  id          uuid primary key default gen_random_uuid(),
  variant_id  uuid not null,
  size_id     uuid not null,
  type_id     uuid not null references public.measurement_types (id),
  value_in    numeric(7,4) not null check (value_in > 0 and value_in < 1000),   -- inches, exact (1/16 needs 4 decimals)
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (size_id, variant_id) references public.sizes (id, variant_id),
  unique (size_id, type_id)
);
create index measurements_type_idx on public.measurements (type_id);
create index measurements_variant_idx on public.measurements (variant_id);

-- ---------------------------------------------------------------- print types > sizes > locations
create table public.print_sizes (
  id            uuid primary key default gen_random_uuid(),
  print_type_id uuid not null references public.print_types (id),
  name          text not null check (char_length(btrim(name)) between 1 and 40),
  sort_order    int  not null default 0,
  archived_at   timestamptz,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, print_type_id)
);
create unique index print_sizes_name_uq on public.print_sizes (print_type_id, lower(btrim(name)));

create function public.print_sizes_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.print_types where id = new.print_type_id and is_none) then
    raise exception 'The "no print" type has no print sizes.' using errcode = '23514', hint = 'user';
  end if;
  return new;
end $$;
create trigger print_sizes_guard before insert or update on public.print_sizes for each row execute function public.print_sizes_guard();

create table public.print_locations (
  id            uuid primary key default gen_random_uuid(),
  print_size_id uuid not null references public.print_sizes (id),
  name          text not null check (char_length(btrim(name)) between 1 and 40),
  sort_order    int  not null default 0,
  archived_at   timestamptz,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index print_locations_name_uq on public.print_locations (print_size_id, lower(btrim(name)));

-- ---------------------------------------------------------------- triggers, RLS (staff read, admin write, no delete)
do $$
declare t text;
begin
  foreach t in array array['categories','products','gsm_options','fabrics','materials','importers','measurement_types','print_types','suppliers',
    'product_variants','fabric_compositions','sizes','measurements','print_sizes','print_locations']
  loop
    execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', t || '_updated_at', t);
    execute format('create trigger %I after insert or update on public.%I for each row execute function public.audit_row()', t || '_audit', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_active_user())', t || '_select', t);
    if t <> 'fabric_compositions' then      -- compositions are written only by save_fabric_composition()
      execute format('grant select, insert, update on public.%I to authenticated', t);
      execute format('create policy %I on public.%I for insert to authenticated with check (public.is_admin())', t || '_insert', t);
      execute format('create policy %I on public.%I for update to authenticated using (public.is_admin()) with check (public.is_admin())', t || '_update', t);
    else
      execute format('grant select on public.%I to authenticated', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- seed: only what the business owner listed
insert into public.categories (name, sort_order) values ('unisex', 1), ('men', 2), ('women', 3);
insert into public.products (name, sort_order) values ('t-shirt', 1), ('collar t-shirt/polo', 2), ('shorts', 3), ('denim', 4), ('frocks', 5);
insert into public.product_variants (product_id, name, sort_order)
select p.id, v.name, v.ord from public.products p, (values ('oversize', 1), ('regular', 2), ('raglan', 3)) v(name, ord) where p.name = 't-shirt';

insert into public.colors (name) select 'apple green' where not exists (select 1 from public.colors where lower(name) = 'apple green');
-- (black and white already exist from the legacy catalog; seeded there with the same names, capitalised)

insert into public.gsm_options (label, sort_order) values ('190', 1), ('220', 2), ('230', 3), ('mix', 4);
insert into public.materials (name) values ('polyester'), ('cotton');
insert into public.fabrics (name, sort_order) values ('poly cotton', 1), ('cotton', 2), ('single jersey', 3);
insert into public.fabric_compositions (fabric_id, material_id, percent)
select f.id, m.id, v.pct from (values ('poly cotton','polyester',65), ('poly cotton','cotton',35), ('cotton','cotton',100),
  ('single jersey','polyester',20), ('single jersey','cotton',80)) v(fabric, material, pct)
  join public.fabrics f on f.name = v.fabric join public.materials m on m.name = v.material;
insert into public.importers (name, sort_order) values ('local', 1), ('imported', 2);

-- Sizes and measurements: only for t-shirt > oversize, the data the owner provided.
insert into public.sizes (product_id, variant_id, label, sort_order)
select v.product_id, v.id, s.label, s.ord from public.product_variants v join public.products p on p.id = v.product_id,
  (values ('S', 1), ('M', 2), ('L', 3), ('XL', 4)) s(label, ord) where p.name = 't-shirt' and v.name = 'oversize';
insert into public.measurement_types (name, sort_order) values ('shoulder width', 1), ('chest width', 2), ('body length', 3), ('sleeve length', 4);
insert into public.measurements (variant_id, size_id, type_id, value_in)
select z.variant_id, z.id, t.id, d.v
  from (values
    ('S','shoulder width',19.75), ('M','shoulder width',20.75), ('L','shoulder width',21.75), ('XL','shoulder width',22.75),
    ('S','chest width',20), ('M','chest width',21), ('L','chest width',22), ('XL','chest width',23),
    ('S','body length',27.5), ('M','body length',28.5), ('L','body length',29.5), ('XL','body length',30.5),
    ('S','sleeve length',9), ('M','sleeve length',9.375), ('L','sleeve length',9.625), ('XL','sleeve length',10.625)) d(size, type, v)
  join public.sizes z on z.label = d.size
  join public.product_variants pv on pv.id = z.variant_id and pv.name = 'oversize'
  join public.measurement_types t on t.name = d.type;

insert into public.print_types (name, sort_order, is_none) values ('DTF', 1, false), ('high build (rubber print)', 2, false), ('puff print', 3, false), ('no print', 4, true);
-- Print sizes and locations were listed once; they are seeded for every real print type and are editable per type.
insert into public.print_sizes (print_type_id, name, sort_order)
select t.id, s.name, s.ord from public.print_types t, (values ('A2',1),('A3',2),('A4',3),('A5',4),('A6',5)) s(name, ord) where not t.is_none;
insert into public.print_locations (print_size_id, name, sort_order)
select z.id, l.name, l.ord from public.print_sizes z,
  (values ('left chest',1),('center chest',2),('front',3),('back',4),('upper back',5)) l(name, ord);

-- Suppliers: names only. What each one supplies was not stated, so all three flags start off for an admin to set.
insert into public.suppliers (name, sort_order) values ('ceylonwholesaler', 1), ('online thoga kade', 2);
