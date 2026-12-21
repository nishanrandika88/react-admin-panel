-- Browser tab: a favicon (uploaded like the logo, into the public branding bucket) and an editable tab title.

alter table public.app_settings
  add column favicon_path text check (favicon_path is null or favicon_path ~ '^favicon/[A-Za-z0-9._-]{1,100}$'),
  add column tab_title    text check (tab_title is null or (char_length(btrim(tab_title)) between 1 and 60));
grant update (favicon_path, tab_title) on public.app_settings to authenticated;   -- row policy already limits updates to admins

-- The sign-in page also needs the tab title and icon, so the same anon-readable function returns them.
drop function public.public_branding();
create function public.public_branding() returns table (business_name text, logo_path text, favicon_path text, tab_title text)
language sql stable security definer set search_path = '' as $$
  select business_name, logo_path, favicon_path, tab_title from public.app_settings
$$;
revoke all on function public.public_branding() from public;
grant execute on function public.public_branding() to anon, authenticated;
