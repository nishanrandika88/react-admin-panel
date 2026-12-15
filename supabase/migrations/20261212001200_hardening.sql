-- Part 7: hardening found by the security review. No behaviour change for the app.
-- (Earlier migrations are untouched; this only tightens function settings and execute rights.)

-- 1. Helpers that had no fixed search_path now have one (the bodies use no unqualified objects).
alter function public.audit_immutable()                    set search_path = '';
alter function public.set_updated_at()                     set search_path = '';
alter function public.order_transition_allowed(public.order_status, public.order_status) set search_path = '';

-- 2. Trigger functions are never meant to be called by API clients. Postgres already refuses a direct call
--    ("trigger functions can only be called as triggers"), but they should not be executable at all.
--    EXECUTE is checked when a trigger is created, not when it fires, so triggers keep working.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.prorettype = 'trigger'::regtype
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')   -- skip extension-owned
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

-- 3. Anonymous visitors may call exactly one function: public_branding() (name + logo for the sign-in page).
--    These pure helpers stay available to signed-in users and the service role.
do $$
declare f text;
begin
  foreach f in array array[
    'public.stock_key(text, uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid)',
    'public._packing_key(jsonb)',
    'public.order_transition_allowed(public.order_status, public.order_status)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

-- 4. Future functions are not callable by anon unless a migration grants it on purpose.
alter default privileges in schema public revoke execute on functions from anon;
