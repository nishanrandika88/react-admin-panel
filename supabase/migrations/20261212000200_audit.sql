-- Phase 1: append-only audit trail. Written only by trigger; readable only by admins.
-- Credentials never reach this table: passwords/emails are not columns of audited tables, and
-- audit_row() takes a per-table denylist of columns to omit.

create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor_id   uuid,                       -- null = system / dashboard / bootstrap
  table_name text not null,
  row_id     text,
  action     text not null check (action in ('insert', 'update', 'archive', 'cancel', 'transition')),
  old_data   jsonb,
  new_data   jsonb
);
create index audit_log_row_idx   on public.audit_log (table_name, row_id, at);
create index audit_log_actor_idx on public.audit_log (actor_id, at);

alter table public.audit_log enable row level security;
alter table public.audit_log force row level security;
revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;
grant select on public.audit_log to service_role;
create policy audit_log_select on public.audit_log
  for select to authenticated using (public.is_admin());

create function public.audit_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only' using errcode = '42501';
end $$;
create trigger audit_log_no_change before update or delete on public.audit_log
  for each row execute function public.audit_immutable();
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function public.audit_immutable();

-- Generic row audit. Usage: create trigger ... execute function public.audit_row('col_to_omit', ...)
create function public.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_skip  text[] := coalesce(tg_argv, '{}'::text[]) || array['updated_at'];
  v_actor uuid   := coalesce(auth.uid(), nullif(current_setting('app.actor_id', true), '')::uuid);
  v_old   jsonb;
  v_new   jsonb;
  v_action text;
begin
  if tg_op = 'INSERT' then
    v_new := to_jsonb(new) - v_skip;
    insert into public.audit_log (actor_id, table_name, row_id, action, new_data)
    values (v_actor, tg_table_name, to_jsonb(new) ->> 'id', 'insert', v_new);
    return new;
  end if;

  select coalesce(jsonb_object_agg(n.key, n.value), '{}'::jsonb) into v_new
    from jsonb_each(to_jsonb(new)) n
   where n.key <> all (v_skip) and (to_jsonb(old) -> n.key) is distinct from n.value;
  if v_new = '{}'::jsonb then
    return new;                       -- nothing audit-worthy changed
  end if;
  select jsonb_object_agg(k, to_jsonb(old) -> k) into v_old from jsonb_object_keys(v_new) k;

  v_action := case
    when (to_jsonb(old) ->> 'archived_at') is null and (to_jsonb(new) ->> 'archived_at') is not null then 'archive'
    else 'update' end;
  insert into public.audit_log (actor_id, table_name, row_id, action, old_data, new_data)
  values (v_actor, tg_table_name, to_jsonb(new) ->> 'id', v_action, v_old, v_new);
  return new;
end $$;

revoke all on function public.audit_row() from public, anon, authenticated;

create trigger profiles_audit after insert or update on public.profiles
  for each row execute function public.audit_row();
create trigger app_settings_audit after update on public.app_settings
  for each row execute function public.audit_row();
