-- Upgrade step 1: customers, the sellable product model (designs > products > variants) and product images.
-- Additive only: no existing table loses a column or a row, existing orders keep working exactly as before.
--   * customers: one row per phone number; orders link to it so returning customers can be recognised.
--   * designs / sellable_products / sellable_variants: what customers buy, distinct from the blank garment stock.
--   * product_images: metadata for files in the PRIVATE 'product-images' bucket.
-- Rollback notes are at the bottom of this file.

-- ================================================================ customers
create sequence public.customer_number_seq;

-- The same person writes a number as 0771234567, +94 77 123 4567 or 077-123-4567. The key is the last 9 digits
-- (all digits when shorter), so those three match. Two different people never share a 9-digit tail by accident
-- inside one shop's customer list in any realistic way; if it ever happens staff can see both on the Customers page.
create function public.phone_key(p text) returns text
language sql immutable set search_path = '' as $$
  select case when length(d) >= 9 then right(d, 9) else d end
    from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) s
$$;

create table public.customers (
  id          uuid primary key default gen_random_uuid(),
  display_id  text not null unique,                                      -- CUS-000123, set by trigger, immutable
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  phone       text not null check (phone ~ '^\+?[0-9 ()-]{7,20}$' and char_length(regexp_replace(phone, '\D', '', 'g')) between 7 and 15),
  phone_key   text generated always as (public.phone_key(phone)) stored,
  email       text check (email is null or (char_length(email) <= 200 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  address     text not null default '' check (char_length(address) <= 400),
  notes       text check (char_length(notes) <= 1000),
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- One live customer per phone number: this is what "returning customer" means.
create unique index customers_phone_live_uq on public.customers (phone_key) where archived_at is null;
create index customers_name_idx on public.customers (lower(name));

create function public.customers_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.display_id := 'CUS-' || lpad(nextval('public.customer_number_seq')::text, 6, '0');
  new.created_by := auth.uid();
  return new;
end $$;
create trigger customers_a_before_insert before insert on public.customers for each row execute function public.customers_before_insert();

create function public.customers_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.display_id is distinct from old.display_id then raise exception 'The customer number cannot change.' using errcode = '23514', hint = 'user'; end if;
  if new.archived_at is distinct from old.archived_at and auth.uid() is not null and not public.is_admin() then
    raise exception 'Only an administrator can deactivate or reactivate a customer.' using errcode = '42501', hint = 'user';
  end if;
  return new;
end $$;
create trigger customers_b_before_update before update on public.customers for each row execute function public.customers_before_update();
create trigger customers_updated_at before update on public.customers for each row execute function public.set_updated_at();
create trigger customers_audit after insert or update on public.customers for each row execute function public.audit_row();

alter table public.customers enable row level security;
alter table public.customers force row level security;
revoke all on public.customers from anon, authenticated;
grant all on public.customers to service_role;
grant select on public.customers to authenticated;
grant insert (name, phone, email, address, notes) on public.customers to authenticated;
grant update (name, phone, email, address, notes, archived_at) on public.customers to authenticated;
grant usage on sequence public.customer_number_seq to service_role;
create policy customers_select on public.customers for select to authenticated using (public.is_active_user());
create policy customers_insert on public.customers for insert to authenticated with check (public.is_active_user());
create policy customers_update on public.customers for update to authenticated using (public.is_active_user()) with check (public.is_active_user());

-- Orders keep their own copy of name, phone and address (a snapshot); customer_id only says who they belong to.
alter table public.orders add column customer_id uuid references public.customers (id);
create index orders_customer_id_idx on public.orders (customer_id);

-- New order: attach the customer with this phone number, or create one. Existing customer details are never
-- overwritten by an order (edit them on the Customers page).
create function public.orders_attach_customer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_key text := public.phone_key(new.contact_number);
begin
  select id into v_id from public.customers where phone_key = v_key and archived_at is null;
  if v_id is null then
    insert into public.customers (name, phone, address) values (new.customer_name, new.contact_number, new.address)
      on conflict (phone_key) where archived_at is null do nothing
      returning id into v_id;
    if v_id is null then select id into v_id from public.customers where phone_key = v_key and archived_at is null; end if;
  end if;
  new.customer_id := v_id;
  return new;
end $$;
create trigger orders_b_customer before insert on public.orders for each row execute function public.orders_attach_customer();

-- Back-fill: one customer per phone number from existing orders (most recent order's name and address), then link.
-- The user triggers on orders are switched off for this one statement so closed orders are not "edited" and the
-- audit log does not fill with link entries; the whole migration is one transaction.
do $$
begin
  insert into public.customers (name, phone, address, created_by)
  select distinct on (public.phone_key(o.contact_number)) o.customer_name, o.contact_number, o.address, null
    from public.orders o
   where public.phone_key(o.contact_number) <> ''
   order by public.phone_key(o.contact_number), o.created_at desc
  on conflict (phone_key) where archived_at is null do nothing;
  alter table public.orders disable trigger user;
  update public.orders o set customer_id = c.id from public.customers c where c.phone_key = public.phone_key(o.contact_number) and c.archived_at is null;
  alter table public.orders enable trigger user;
end $$;

-- ================================================================ designs, sellable products, variants
create type public.garment_audience as enum ('kids', 'women', 'men', 'unisex');
create sequence public.design_number_seq;
create sequence public.sku_number_seq;

-- A design is the artwork + how it is printed (DTF, puff, high-build...). Customers do not buy a design alone.
create table public.designs (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique,                                    -- DES-0001, immutable
  name          text not null check (char_length(btrim(name)) between 1 and 120),
  description   text check (char_length(description) <= 1000),
  print_type_id uuid references public.print_types (id),               -- technique; "No print" is not a design
  archived_at   timestamptz,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index designs_name_uq on public.designs (lower(btrim(name)));

-- A design on a garment type and audience, e.g. "Sunset DTF - Oversize - Unisex". This is what is listed and sold.
create table public.sellable_products (
  id          uuid primary key default gen_random_uuid(),
  design_id   uuid not null references public.designs (id),
  variant_id  uuid not null references public.product_variants (id),   -- garment type (oversize, regular, raglan...)
  audience    public.garment_audience not null,
  name        text not null check (char_length(btrim(name)) between 1 and 160),
  description text check (char_length(description) <= 1000),
  archived_at timestamptz,
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (design_id, variant_id, audience),
  unique (id, variant_id)
);

-- The exact thing on the shelf: product + colour + size. Its SKU is NOT the blank garment's stock line:
-- several designs can consume the same blank.
create table public.sellable_variants (
  id                  uuid primary key default gen_random_uuid(),
  sku                 text not null unique,                              -- SKU-000123, immutable
  sellable_product_id uuid not null,
  variant_id          uuid not null,
  color_id            uuid not null references public.colors (id),
  size_id             uuid not null,
  archived_at         timestamptz,
  created_by          uuid references public.profiles (id) default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  foreign key (sellable_product_id, variant_id) references public.sellable_products (id, variant_id),
  foreign key (size_id, variant_id) references public.sizes (id, variant_id),
  unique (sellable_product_id, color_id, size_id),
  unique (id, sellable_product_id)
);
create index sellable_products_design_idx on public.sellable_products (design_id);
create index sellable_variants_color_idx  on public.sellable_variants (color_id);

create function public.catalog_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'designs' then new.code := 'DES-' || lpad(nextval('public.design_number_seq')::text, 4, '0');
  else new.sku := 'SKU-' || lpad(nextval('public.sku_number_seq')::text, 6, '0'); end if;
  new.created_by := auth.uid();
  return new;
end $$;
create trigger designs_a_before_insert before insert on public.designs for each row execute function public.catalog_before_insert();
create trigger sellable_variants_a_before_insert before insert on public.sellable_variants for each row execute function public.catalog_before_insert();

create function public.designs_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_none boolean;
begin
  if tg_op = 'UPDATE' and new.code is distinct from old.code then raise exception 'The design code cannot change.' using errcode = '23514', hint = 'user'; end if;
  if new.print_type_id is not null then
    select is_none into v_none from public.print_types where id = new.print_type_id;
    if v_none then raise exception '"No print" cannot be a design''s print type.' using errcode = '23514', hint = 'user'; end if;
    if tg_op = 'INSERT' then perform public._assert_active('print_types', new.print_type_id, 'print type'); end if;
  end if;
  return new;
end $$;

-- New rows may only point at active things (old rows keep working if something is deactivated later).
create function public.sellable_products_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.design_id <> old.design_id or new.variant_id <> old.variant_id or new.audience <> old.audience then
      raise exception 'A product''s design, type and audience cannot change. Deactivate it and add a new one.' using errcode = '23514', hint = 'user';
    end if;
  else
    perform public._assert_active('designs', new.design_id, 'design');
    perform public._assert_active('product_variants', new.variant_id, 'product type');
  end if;
  return new;
end $$;

create function public.sellable_variants_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.sku is distinct from old.sku or new.sellable_product_id <> old.sellable_product_id or new.color_id <> old.color_id or new.size_id <> old.size_id then
      raise exception 'A variant''s product, colour and size cannot change. Deactivate it and add a new one.' using errcode = '23514', hint = 'user';
    end if;
  else
    perform public._assert_active('sellable_products', new.sellable_product_id, 'product');
    perform public._assert_active('colors', new.color_id, 'colour');
    perform public._assert_active('sizes', new.size_id, 'size');
  end if;
  return new;
end $$;
create trigger designs_b_write before insert or update on public.designs for each row execute function public.designs_before_write();
create trigger sellable_products_b_write before insert or update on public.sellable_products for each row execute function public.sellable_products_before_write();
create trigger sellable_variants_b_write before insert or update on public.sellable_variants for each row execute function public.sellable_variants_before_write();

do $$
declare t text;
begin
  foreach t in array array['designs', 'sellable_products', 'sellable_variants'] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', t || '_updated_at', t);
    execute format('create trigger %I after insert or update on public.%I for each row execute function public.audit_row()', t || '_audit', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_active_user())', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.is_admin())', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.is_admin()) with check (public.is_admin())', t || '_update', t);
  end loop;
end $$;
grant insert (name, description, print_type_id) on public.designs to authenticated;
grant update (name, description, print_type_id, archived_at) on public.designs to authenticated;
grant insert (design_id, variant_id, audience, name, description) on public.sellable_products to authenticated;
grant update (name, description, archived_at) on public.sellable_products to authenticated;
grant insert (sellable_product_id, variant_id, color_id, size_id) on public.sellable_variants to authenticated;
grant update (archived_at) on public.sellable_variants to authenticated;
grant usage on sequence public.design_number_seq, public.sku_number_seq to service_role;

-- ================================================================ product images
-- Files live in the PRIVATE 'product-images' bucket (viewed with short-lived signed links). This table is the
-- reference. A "removed" image is archived, never deleted, so history stays and the file name is still known
-- if a stray file ever needs cleaning up. Every upload gets a fresh file name, so one file belongs to one row.
create type public.image_kind as enum ('front', 'back', 'print_closeup', 'size_chart', 'lifestyle', 'other');

create table public.product_images (
  id                  uuid primary key default gen_random_uuid(),
  design_id           uuid references public.designs (id),
  sellable_product_id uuid references public.sellable_products (id),
  sellable_variant_id uuid references public.sellable_variants (id),
  storage_path        text not null unique
                      check (storage_path ~ '^(design|product|variant)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$'),
  mime_type           text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes          int  not null check (size_bytes between 1 and 5242880),
  kind                public.image_kind not null default 'other',
  alt_text            text check (char_length(alt_text) <= 200),
  sort_order          int  not null default 0,
  is_cover            boolean not null default false,
  archived_at         timestamptz,
  created_by          uuid references public.profiles (id) default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (num_nonnulls(design_id, sellable_product_id, sellable_variant_id) = 1),
  check (not is_cover or archived_at is null)
);
create unique index product_images_cover_design_uq  on public.product_images (design_id)           where is_cover and design_id is not null;
create unique index product_images_cover_product_uq on public.product_images (sellable_product_id) where is_cover and sellable_product_id is not null;
create unique index product_images_cover_variant_uq on public.product_images (sellable_variant_id) where is_cover and sellable_variant_id is not null;
create index product_images_design_idx  on public.product_images (design_id)           where design_id is not null;
create index product_images_product_idx on public.product_images (sellable_product_id) where sellable_product_id is not null;
create index product_images_variant_idx on public.product_images (sellable_variant_id) where sellable_variant_id is not null;

create function public.product_images_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := coalesce(new.design_id, new.sellable_product_id, new.sellable_variant_id);
        v_prefix text; v_n int; v_next int;
begin
  if tg_op = 'INSERT' then
    v_prefix := case when new.design_id is not null then 'design' when new.sellable_product_id is not null then 'product' else 'variant' end;
    if split_part(new.storage_path, '/', 1) <> v_prefix or split_part(new.storage_path, '/', 2) <> v_owner::text then
      raise exception 'That file does not belong to this item.' using errcode = '23514', hint = 'user';
    end if;
    select count(*), coalesce(max(sort_order), -1) + 1 into v_n, v_next from public.product_images
     where archived_at is null and design_id is not distinct from new.design_id
       and sellable_product_id is not distinct from new.sellable_product_id and sellable_variant_id is not distinct from new.sellable_variant_id;
    if v_n >= 12 then raise exception 'An item can have up to 12 images. Remove one first.' using errcode = '23514', hint = 'user'; end if;
    new.sort_order := v_next;
    new.is_cover := (v_n = 0);                   -- the first image is the cover until staff pick another
    new.archived_at := null; new.created_by := auth.uid();
  else
    if new.storage_path <> old.storage_path or new.design_id is distinct from old.design_id
       or new.sellable_product_id is distinct from old.sellable_product_id or new.sellable_variant_id is distinct from old.sellable_variant_id
       or new.mime_type <> old.mime_type or new.size_bytes <> old.size_bytes then
      raise exception 'An image''s file and owner cannot change. Upload a new image instead.' using errcode = '23514', hint = 'user';
    end if;
    if new.archived_at is not null then new.is_cover := false; end if;
    if old.archived_at is not null and new.archived_at is null then raise exception 'A removed image cannot be restored. Upload it again.' using errcode = '23514', hint = 'user'; end if;
  end if;
  return new;
end $$;
create trigger product_images_b_write before insert or update on public.product_images for each row execute function public.product_images_before_write();
create trigger product_images_updated_at before update on public.product_images for each row execute function public.set_updated_at();
create trigger product_images_audit after insert or update on public.product_images for each row execute function public.audit_row();

alter table public.product_images enable row level security;
alter table public.product_images force row level security;
revoke all on public.product_images from anon, authenticated;
grant all on public.product_images to service_role;
grant select on public.product_images to authenticated;
grant insert (design_id, sellable_product_id, sellable_variant_id, storage_path, mime_type, size_bytes, kind, alt_text) on public.product_images to authenticated;
grant update (kind, alt_text, archived_at) on public.product_images to authenticated;      -- cover and order go through the functions below
create policy product_images_select on public.product_images for select to authenticated using (public.is_active_user());
create policy product_images_insert on public.product_images for insert to authenticated with check (public.is_active_user());
create policy product_images_update on public.product_images for update to authenticated using (public.is_active_user()) with check (public.is_active_user());

-- Make one image the cover. Two statements on purpose: the unique index allows only one cover per owner.
create function public.set_cover_image(p_image uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.product_images;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select * into r from public.product_images where id = p_image and archived_at is null;
  if not found then raise exception 'That image no longer exists.' using errcode = 'P0002', hint = 'user'; end if;
  perform set_config('app.actor_id', auth.uid()::text, true);
  update public.product_images set is_cover = false
   where is_cover and design_id is not distinct from r.design_id and sellable_product_id is not distinct from r.sellable_product_id
     and sellable_variant_id is not distinct from r.sellable_variant_id;
  update public.product_images set is_cover = true where id = p_image;
end $$;

-- Put images in the given order (all of an owner's live images, first = position 0).
create function public.reorder_images(p_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_owners int;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select count(distinct (coalesce(design_id, sellable_product_id, sellable_variant_id))) into v_owners
    from public.product_images where id = any (p_ids) and archived_at is null;
  if v_owners > 1 then raise exception 'Those images belong to different items.' using errcode = '23514', hint = 'user'; end if;
  perform set_config('app.actor_id', auth.uid()::text, true);
  update public.product_images i set sort_order = o.pos - 1
    from unnest(p_ids) with ordinality as o(id, pos) where i.id = o.id and i.archived_at is null;
end $$;
revoke all on function public.set_cover_image(uuid), public.reorder_images(uuid[]) from public, anon;
grant execute on function public.set_cover_image(uuid), public.reorder_images(uuid[]) to authenticated, service_role;

-- Storage: private bucket, images only, 5 MB. Signed links are made by the signed-in user's own session.
-- Staff and admins may add and remove product photos; nobody else (and not anonymous visitors) can touch the bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', false, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy product_images_obj_read   on storage.objects for select to authenticated
  using (bucket_id = 'product-images' and public.is_active_user());
create policy product_images_obj_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_active_user()
    and name ~ '^(design|product|variant)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$');
create policy product_images_obj_delete on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and public.is_active_user());
-- no UPDATE policy: a file is never overwritten or renamed, only added or removed

-- Trigger functions are never callable by API clients (same rule as 20261212001200_hardening.sql).
do $$
declare f text;
begin
  foreach f in array array['public.customers_before_insert()', 'public.customers_before_update()', 'public.orders_attach_customer()',
    'public.catalog_before_insert()', 'public.designs_before_write()', 'public.sellable_products_before_write()', 'public.sellable_variants_before_write()', 'public.product_images_before_write()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  revoke all on function public.phone_key(text) from public, anon;
  grant execute on function public.phone_key(text) to authenticated, service_role;
end $$;

-- ROLLBACK (manual, only if nothing depends on it yet):
--   drop policy product_images_obj_read/insert/delete on storage.objects; delete bucket 'product-images' (after emptying it in the dashboard);
--   drop table product_images, sellable_variants, sellable_products, designs; alter table orders drop column customer_id;
--   drop trigger orders_b_customer; drop table customers; drop the functions, sequences and enum types created above.
