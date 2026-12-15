-- Phase 2: product catalog and size charts.
-- Staff: read-only. Admin: insert/update. Nobody: delete (rows are archived or flagged unavailable).
--
-- Design note: order-form options (product_styles: Raglan, Oversize Plain, ...) are NOT tied to a size
-- chart by a column. size_charts are independent (per product type + adult/kids audience); the admin links
-- them with style_size_charts, one chart per (style, audience). Offered sizes come from that link only.
-- Measurements are never invented: value is NULL ("placeholder, not provided") until an admin enters one.

-- ---------------------------------------------------------------- tables
create type public.size_audience as enum ('adult', 'kids');

create table public.product_types (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 60),
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index product_types_name_uq on public.product_types (lower(btrim(name)));

create table public.product_styles (
  id          uuid primary key default gen_random_uuid(),
  type_id     uuid not null references public.product_types (id),
  name        text not null check (char_length(btrim(name)) between 1 and 60),
  description text check (char_length(description) <= 500),
  sort_order  int  not null default 0,
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, type_id)
);
create unique index product_styles_name_uq on public.product_styles (type_id, lower(btrim(name)));

create table public.colors (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 40),
  hex         text check (hex ~ '^#[0-9a-fA-F]{6}$'),
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index colors_name_uq on public.colors (lower(btrim(name)));

create table public.style_colors (
  id           uuid primary key default gen_random_uuid(),
  style_id     uuid not null references public.product_styles (id),
  color_id     uuid not null references public.colors (id),
  is_available boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (style_id, color_id)
);
create index style_colors_color_idx on public.style_colors (color_id);

create table public.size_charts (
  id          uuid primary key default gen_random_uuid(),
  type_id     uuid not null references public.product_types (id),
  name        text not null check (char_length(btrim(name)) between 1 and 60),
  audience    public.size_audience not null,
  unit        text not null default 'cm' check (unit in ('cm', 'in')),
  notes       text check (char_length(notes) <= 500),
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, type_id, audience)
);
create unique index size_charts_name_uq on public.size_charts (type_id, lower(btrim(name)));

create table public.size_chart_sizes (
  id           uuid primary key default gen_random_uuid(),
  chart_id     uuid not null references public.size_charts (id),
  size_label   text not null check (char_length(btrim(size_label)) between 1 and 12),
  size_rank    smallint not null check (size_rank >= 0),   -- display / sort order, small to large
  is_available boolean not null default true,              -- false = stop offering; never deleted
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (id, chart_id)
);
create unique index size_chart_sizes_label_uq on public.size_chart_sizes (chart_id, lower(btrim(size_label)));
create index size_chart_sizes_rank_idx on public.size_chart_sizes (chart_id, size_rank);

create table public.size_chart_points (
  id          uuid primary key default gen_random_uuid(),
  chart_id    uuid not null references public.size_charts (id),
  name        text not null check (char_length(btrim(name)) between 1 and 40),  -- e.g. "Chest width"
  point_rank  smallint not null check (point_rank >= 0),
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, chart_id)
);
create unique index size_chart_points_name_uq on public.size_chart_points (chart_id, lower(btrim(name)));

create table public.size_chart_measurements (
  id             uuid primary key default gen_random_uuid(),
  chart_id       uuid not null,
  size_id        uuid not null,
  point_id       uuid not null,
  value          numeric(6,1) check (value > 0),
  is_placeholder boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (size_id, chart_id)  references public.size_chart_sizes  (id, chart_id),
  foreign key (point_id, chart_id) references public.size_chart_points (id, chart_id),
  unique (size_id, point_id),
  -- a real (non-placeholder) measurement must have a value
  check (value is not null or is_placeholder)
);
create index size_chart_measurements_chart_idx on public.size_chart_measurements (chart_id);
create index size_chart_measurements_point_idx on public.size_chart_measurements (point_id);

-- Which chart a style uses for each audience. At most one chart per (style, audience); the composite FKs
-- guarantee the chart really is of that audience and of the style's product type.
create table public.style_size_charts (
  id         uuid primary key default gen_random_uuid(),
  style_id   uuid not null,
  type_id    uuid not null,
  audience   public.size_audience not null,
  chart_id   uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (style_id, type_id) references public.product_styles (id, type_id),
  foreign key (chart_id, type_id, audience) references public.size_charts (id, type_id, audience),
  unique (style_id, audience)
);
create index style_size_charts_chart_idx on public.style_size_charts (chart_id, type_id, audience);

-- ---------------------------------------------------------------- triggers: updated_at, audit
do $$
declare t text;
begin
  foreach t in array array['product_types','product_styles','colors','style_colors','size_charts',
    'size_chart_sizes','size_chart_points','size_chart_measurements','style_size_charts']
  loop
    execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', t || '_updated_at', t);
    execute format('create trigger %I after insert or update on public.%I for each row execute function public.audit_row()', t || '_audit', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- RLS: staff read, admin write, nobody delete
do $$
declare t text;
begin
  foreach t in array array['product_types','product_styles','colors','style_colors','size_charts',
    'size_chart_sizes','size_chart_points','size_chart_measurements','style_size_charts']
  loop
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

-- ---------------------------------------------------------------- offered sizes (the constraint, server side)
-- Sizes an order may use for a style + audience: the chart linked to that pair, only if neither the style
-- nor the chart is archived, and only sizes still marked available. SECURITY INVOKER: RLS applies.
create function public.offered_sizes(p_style uuid, p_audience public.size_audience)
returns table (size_id uuid, size_label text, size_rank smallint)
language sql stable set search_path = '' as $$
  select z.id, z.size_label, z.size_rank
    from public.product_styles s
    join public.style_size_charts l on l.style_id = s.id and l.audience = p_audience
    join public.size_charts c       on c.id = l.chart_id
    join public.size_chart_sizes z  on z.chart_id = c.id
   where s.id = p_style and s.archived_at is null and c.archived_at is null and z.is_available
   order by z.size_rank, z.size_label
$$;
revoke all on function public.offered_sizes(uuid, public.size_audience) from public, anon;
grant execute on function public.offered_sizes(uuid, public.size_audience) to authenticated, service_role;

-- ---------------------------------------------------------------- initial configuration (editable by admins)
-- Option names and the XS–3XL range come from the business owner. NO measurement values are seeded, and no
-- style is linked to a chart: an admin does both in the app. Kids sizes are left for the admin to define.
insert into public.product_types (name) values ('T-shirt');

insert into public.product_styles (type_id, name, sort_order)
select t.id, v.name, v.ord from public.product_types t,
  (values ('Raglan', 1), ('Oversize Plain', 2), ('Oversize Printed', 3), ('Regular Fit', 4), ('Crop Top', 5)) v(name, ord)
 where t.name = 'T-shirt';

insert into public.size_charts (type_id, name, audience, notes)
select t.id, v.name, v.aud::public.size_audience, 'Measurements are placeholders until entered by an admin.'
  from public.product_types t, (values ('Adult', 'adult'), ('Kids', 'kids')) v(name, aud) where t.name = 'T-shirt';

insert into public.size_chart_sizes (chart_id, size_label, size_rank)
select c.id, v.label, v.rk from public.size_charts c,
  (values ('XS', 1), ('S', 2), ('M', 3), ('L', 4), ('XL', 5), ('2XL', 6), ('3XL', 7)) v(label, rk)
 where c.name = 'Adult';

insert into public.size_chart_points (chart_id, name, point_rank)
select c.id, v.name, v.rk from public.size_charts c,
  (values ('Chest width', 1), ('Body length', 2), ('Sleeve length', 3)) v(name, rk);

insert into public.size_chart_measurements (chart_id, size_id, point_id, value, is_placeholder)
select z.chart_id, z.id, p.id, null, true
  from public.size_chart_sizes z join public.size_chart_points p on p.chart_id = z.chart_id;
