-- Orphan-picture cleanup: find files in the private product-images bucket that no picture record points at.
-- Additive and read-only: these functions only LIST and CHECK. Deleting is done by an admin from the app through the
-- Storage API (deleting storage.objects rows in SQL would leave the real file behind). Files younger than one day are
-- never listed, so an upload that is still in progress cannot be caught.

create or replace function public.list_orphan_images()
returns table (name text, created_at timestamptz)
language plpgsql stable security definer set search_path = public, storage as $$
begin
  if not public.is_admin() then raise exception 'Only an administrator can look for unused pictures.' using errcode = '42501', hint = 'user'; end if;
  return query
    select o.name, o.created_at from storage.objects o
    where o.bucket_id = 'product-images'
      and o.created_at < now() - interval '1 day'
      and not exists (select 1 from public.product_images i where i.storage_path = o.name)   -- live or archived: history keeps its record
    order by o.created_at, o.name;
end $$;

-- Re-check right before deleting: returns only the given paths that are STILL orphans (so a picture attached in the meantime is kept).
create or replace function public.confirm_orphan_images(p_paths text[])
returns text[]
language plpgsql stable security definer set search_path = public, storage as $$
begin
  if not public.is_admin() then raise exception 'Only an administrator can remove unused pictures.' using errcode = '42501', hint = 'user'; end if;
  if coalesce(array_length(p_paths, 1), 0) > 500 then raise exception 'Remove at most 500 pictures at a time.' using errcode = '22023', hint = 'user'; end if;
  return coalesce((select array_agg(l.name order by l.name) from public.list_orphan_images() l where l.name = any (p_paths)), '{}');
end $$;

revoke all on function public.list_orphan_images(), public.confirm_orphan_images(text[]) from public, anon;
grant execute on function public.list_orphan_images(), public.confirm_orphan_images(text[]) to authenticated, service_role;

-- ROLLBACK: drop function public.confirm_orphan_images(text[]); drop function public.list_orphan_images();
