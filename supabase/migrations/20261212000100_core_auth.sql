-- Phase 1: profiles (username alias over Supabase Auth), app_settings, role helpers, admin-only RPCs.
-- Passwords and emails are never stored here: they live only in auth.users.

create extension if not exists citext;

create type public.app_role as enum ('admin', 'staff');

create function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- profiles
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete restrict,
  username     citext not null unique
               check (username::text = lower(username::text) and username::text ~ '^[a-z0-9._-]{3,32}$'),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  role         public.app_role not null default 'staff',
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.profiles force row level security;

-- Supabase grants broad default privileges; start from nothing.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;  -- role/is_active/username are NOT client-writable
grant all on public.profiles to service_role;

-- ---------------------------------------------------------------- helpers
-- SECURITY DEFINER + empty search_path: read profiles without recursing into its own RLS.
create function public.is_active_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_active)
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_active and p.role = 'admin')
$$;

-- (named current_app_role: current_role is a reserved SQL keyword)
create function public.current_app_role() returns public.app_role
language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.is_active
$$;

revoke all on function public.is_active_user(), public.is_admin(), public.current_app_role() from public, anon;
grant execute on function public.is_active_user(), public.is_admin(), public.current_app_role() to authenticated, service_role;

-- ---------------------------------------------------------------- profile policies
create policy profiles_select on public.profiles
  for select to authenticated using (public.is_active_user());

create policy profiles_update_own_name on public.profiles
  for update to authenticated
  using (id = auth.uid() and public.is_active_user())
  with check (id = auth.uid());
-- No INSERT/DELETE policy: profiles are created/changed only by the service-only RPCs below.

-- ---------------------------------------------------------------- invariants
create function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.id <> old.id or new.username::text <> old.username::text then
    raise exception 'id and username are immutable' using errcode = '23514';
  end if;
  if old.role = 'admin' and old.is_active and (new.role <> 'admin' or not new.is_active) then
    -- serialise concurrent demotions, then make sure another active admin remains
    perform 1 from public.profiles where role = 'admin' and is_active for update;
    if not exists (
      select 1 from public.profiles where role = 'admin' and is_active and id <> old.id
    ) then
      raise exception 'Cannot demote or deactivate the last active admin' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.guard_profile_update();

-- ---------------------------------------------------------------- service-only RPCs
-- Called by Edge Functions with the service-role key, after the function has verified the caller's JWT.
-- p_actor is recorded for the audit trail and re-checked here (defence in depth).
create function public.admin_create_profile(
  p_actor uuid, p_id uuid, p_username text, p_display_name text, p_role public.app_role
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where id = p_actor and role = 'admin' and is_active) then
    raise exception 'actor is not an active admin' using errcode = '42501';
  end if;
  perform set_config('app.actor_id', p_actor::text, true);
  insert into public.profiles (id, username, display_name, role)
  values (p_id, lower(btrim(p_username)), btrim(p_display_name), p_role);
end $$;

create function public.admin_update_profile(
  p_actor uuid, p_id uuid,
  p_display_name text default null, p_role public.app_role default null, p_is_active boolean default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where id = p_actor and role = 'admin' and is_active) then
    raise exception 'actor is not an active admin' using errcode = '42501';
  end if;
  perform set_config('app.actor_id', p_actor::text, true);
  update public.profiles
     set display_name = coalesce(btrim(p_display_name), display_name),
         role         = coalesce(p_role, role),
         is_active    = coalesce(p_is_active, is_active)
   where id = p_id;
  if not found then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;
end $$;

-- Resolves a username (or, when allowed, a recovery email) to the Auth email of an ACTIVE account.
-- Never exposed to browsers: only the Edge Functions can execute it.
create function public.resolve_account_email(p_identifier text, p_allow_email boolean default false)
returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text
    from auth.users u
    join public.profiles p on p.id = u.id
   where p.is_active
     and (p.username::text = lower(btrim(p_identifier))
          or (p_allow_email and lower(u.email::text) = lower(btrim(p_identifier))))
   limit 1
$$;

revoke all on function
  public.admin_create_profile(uuid, uuid, text, text, public.app_role),
  public.admin_update_profile(uuid, uuid, text, public.app_role, boolean),
  public.resolve_account_email(text, boolean)
  from public, anon, authenticated;
grant execute on function
  public.admin_create_profile(uuid, uuid, text, text, public.app_role),
  public.admin_update_profile(uuid, uuid, text, public.app_role, boolean),
  public.resolve_account_email(text, boolean)
  to service_role;

-- ---------------------------------------------------------------- app_settings (single row)
create table public.app_settings (
  id                    boolean primary key default true check (id),
  business_name         text not null default 'My Shop (placeholder)' check (char_length(btrim(business_name)) between 1 and 120),
  currency_code         char(3) not null default 'LKR' check (currency_code ~ '^[A-Z]{3}$'),
  currency_minor_digits smallint not null default 2 check (currency_minor_digits between 0 and 4),
  timezone              text not null default 'Asia/Colombo',
  updated_by            uuid references public.profiles (id) on delete restrict,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
insert into public.app_settings default values;

create function public.app_settings_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform now() at time zone new.timezone;   -- raises on an unknown time zone
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger app_settings_write before update on public.app_settings
  for each row execute function public.app_settings_before_write();

alter table public.app_settings enable row level security;
alter table public.app_settings force row level security;
revoke all on public.app_settings from anon, authenticated;
grant select on public.app_settings to authenticated;
grant update (business_name, currency_code, currency_minor_digits, timezone) on public.app_settings to authenticated;
grant all on public.app_settings to service_role;

create policy app_settings_select on public.app_settings
  for select to authenticated using (public.is_active_user());
create policy app_settings_update on public.app_settings
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
