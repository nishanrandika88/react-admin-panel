-- Part 6: settings screen support. Logo + display preference on app_settings, a public "branding" bucket
-- (admin write, everyone can read the logo because the sign-in page shows it), and a tiny anon-readable function.

alter table public.app_settings
  add column logo_path   text check (logo_path is null or logo_path ~ '^logo/[A-Za-z0-9._-]{1,100}$'),
  add column date_format text not null default 'dmy' check (date_format in ('dmy', 'mdy', 'ymd'));
grant update (logo_path, date_format) on public.app_settings to authenticated;   -- row policy already limits updates to admins

-- Name + logo only, so the sign-in page can brand itself without opening the settings table to anon.
create function public.public_branding() returns table (business_name text, logo_path text)
language sql stable security definer set search_path = '' as $$
  select business_name, logo_path from public.app_settings
$$;
revoke all on function public.public_branding() from public;
grant execute on function public.public_branding() to anon, authenticated;

-- Storage: public bucket (logo is not sensitive), images only, 512 KB, no SVG (scriptable).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('branding', 'branding', true, 524288, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy branding_read   on storage.objects for select to authenticated using (bucket_id = 'branding');
create policy branding_insert on storage.objects for insert to authenticated with check (bucket_id = 'branding' and public.is_admin());
create policy branding_update on storage.objects for update to authenticated using (bucket_id = 'branding' and public.is_admin()) with check (bucket_id = 'branding' and public.is_admin());
create policy branding_delete on storage.objects for delete to authenticated using (bucket_id = 'branding' and public.is_admin());

-- Dashboard: order counts by status, computed where the data is.
-- SECURITY INVOKER: RLS applies, so it returns exactly what the caller may see.
create function public.dashboard_counts() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_object_agg(status, n), '{}'::jsonb)
    from (select status, count(*)::int as n from public.orders group by status) s
$$;
revoke all on function public.dashboard_counts() from public, anon;
grant execute on function public.dashboard_counts() to authenticated;
