-- Increment: merge duplicate customers.
-- The same person can end up as two customers (a changed mobile number, a typo, a number entered two ways).
-- An ADMIN merges one customer (the source) into another (the one to keep):
--   * the source is deactivated and marked "merged into" the kept customer; it is never deleted;
--   * the source's mobile number becomes an ALIAS of the kept customer, so a future order with that number
--     finds the kept customer instead of creating a new one;
--   * the source's orders are NOT rewritten (closed orders are read-only and keep their own name/phone snapshot);
--     the kept customer's order list simply includes the orders of everyone merged into it;
--   * the kept customer's blank email/address are filled from the source; nothing is overwritten;
--   * a record of the merge keeps the source's complete details, so nothing is lost and it can be undone by hand.
-- There is no automatic "un-merge".
-- Rollback: see the bottom.

alter table public.customers
  add column merged_into_id uuid references public.customers (id),
  add column merged_at timestamptz,
  add check ((merged_into_id is null) = (merged_at is null)),
  add check (merged_into_id is null or (merged_into_id <> id and archived_at is not null));
create index customers_merged_into_idx on public.customers (merged_into_id) where merged_into_id is not null;

create table public.customer_aliases (
  phone_key   text primary key,                                                -- the old number, normalised like customers.phone_key
  phone       text not null,
  customer_id uuid not null references public.customers (id),
  created_at  timestamptz not null default now()
);
create index customer_aliases_customer_idx on public.customer_aliases (customer_id);

create table public.customer_merges (
  id             uuid primary key default gen_random_uuid(),
  client_key     uuid not null unique,
  source_id      uuid not null references public.customers (id),
  target_id      uuid not null references public.customers (id),
  reason         text not null check (char_length(btrim(reason)) between 1 and 300),
  source_details jsonb not null,                                              -- everything the source customer had
  source_orders  int not null,
  created_by     uuid references public.profiles (id) default auth.uid(),
  created_at     timestamptz not null default now(),
  check (source_id <> target_id)
);

create function public.customer_merges_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'A customer merge record cannot be changed or removed.' using errcode = '23514', hint = 'user'; end $$;
create trigger customer_merges_no_change before update or delete on public.customer_merges for each row execute function public.customer_merges_immutable();
create trigger customer_aliases_no_delete before delete on public.customer_aliases for each row execute function public.customer_merges_immutable();
create trigger customer_merges_audit after insert on public.customer_merges for each row execute function public.audit_row();

-- A number that was merged away cannot be entered as a NEW customer, and a merged customer cannot be brought back.
create function public.customers_alias_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  if tg_op = 'UPDATE' then
    if old.merged_into_id is not null and (new.merged_into_id is distinct from old.merged_into_id or new.archived_at is null) then
      raise exception 'This customer was merged into another one and cannot be reactivated. Use the customer it was merged into.' using errcode = '23514', hint = 'user';
    end if;
    if public.phone_key(new.phone) is not distinct from public.phone_key(old.phone) then return new; end if;
  end if;
  if new.archived_at is null then
    select c.display_id, c.name into a from public.customer_aliases al join public.customers c on c.id = al.customer_id
     where al.phone_key = public.phone_key(new.phone) and (tg_op = 'INSERT' or al.customer_id <> new.id);   -- phone_key is generated AFTER before-triggers run, so compute it here
    if found then
      raise exception 'That number now belongs to % (%), merged from another record. Use that customer instead.', a.display_id, a.name using errcode = '23505', hint = 'user';
    end if;
  end if;
  return new;
end $$;
create trigger customers_a2_alias_guard before insert or update on public.customers for each row execute function public.customers_alias_guard();

-- New orders find the kept customer for a merged number
create or replace function public.orders_attach_customer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_key text := public.phone_key(new.contact_number);
begin
  select id into v_id from public.customers where phone_key = v_key and archived_at is null;
  if v_id is null then select customer_id into v_id from public.customer_aliases where phone_key = v_key; end if;
  if v_id is null then
    insert into public.customers (name, phone, address) values (new.customer_name, new.contact_number, new.address)
      on conflict (phone_key) where archived_at is null do nothing
      returning id into v_id;
    if v_id is null then select id into v_id from public.customers where phone_key = v_key and archived_at is null; end if;
  end if;
  new.customer_id := v_id;
  return new;
end $$;

-- The saved customer for a typed number: live by number, or through a merged number. SECURITY INVOKER: RLS applies.
create function public.customer_for_phone(p_phone text) returns setof public.customers
language sql stable set search_path = '' as $$
  select c.* from public.customers c
   where c.archived_at is null
     and (c.phone_key = public.phone_key(p_phone)
          or c.id = (select al.customer_id from public.customer_aliases al where al.phone_key = public.phone_key(p_phone)))
   order by (c.phone_key = public.phone_key(p_phone)) desc limit 1
$$;

-- People who may be the same customer: live customers sharing a name (ignoring case and spacing).
create view public.customer_duplicate_names with (security_invoker = true) as
select lower(btrim(name)) as name_key, array_agg(id order by created_at) as customer_ids, count(*)::int as n
  from public.customers where archived_at is null group by lower(btrim(name)) having count(*) > 1;

-- Merge source INTO target (admin). Idempotent through p_client_key.
create function public.merge_customers(p_source uuid, p_target uuid, p_reason text, p_client_key uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.customers; t public.customers; v_id uuid; v_orders int;
begin
  if not public.is_admin() then raise exception 'Only an administrator can merge customers.' using errcode = '42501', hint = 'user'; end if;
  if p_client_key is null then raise exception 'Missing duplicate-protection key.' using errcode = '23514', hint = 'user'; end if;
  select id into v_id from public.customer_merges where client_key = p_client_key;
  if found then return v_id; end if;
  if p_source is null or p_target is null or p_source = p_target then raise exception 'Choose two different customers.' using errcode = '23514', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter a reason for the merge.' using errcode = '23514', hint = 'user'; end if;
  perform 1 from public.customers where id in (p_source, p_target) order by id for update;
  select * into s from public.customers where id = p_source;
  select * into t from public.customers where id = p_target;
  if s.id is null or t.id is null then raise exception 'That customer does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if s.merged_into_id is not null then raise exception '% was already merged into another customer.', s.display_id using errcode = '23514', hint = 'user'; end if;
  if t.merged_into_id is not null or t.archived_at is not null then raise exception 'Keep an active customer: % is deactivated or merged.', t.display_id using errcode = '23514', hint = 'user'; end if;
  select count(*) into v_orders from public.orders where customer_id = p_source;
  insert into public.customer_merges (client_key, source_id, target_id, reason, source_details, source_orders)
  values (p_client_key, p_source, p_target, btrim(p_reason), to_jsonb(s), v_orders) returning id into v_id;
  if s.phone_key <> t.phone_key then
    insert into public.customer_aliases (phone_key, phone, customer_id) values (s.phone_key, s.phone, p_target)
      on conflict (phone_key) do update set customer_id = excluded.customer_id;
  end if;
  update public.customer_aliases set customer_id = p_target where customer_id = p_source;      -- numbers merged into the source earlier
  update public.customers set email = coalesce(email, s.email), address = case when address = '' then s.address else address end where id = p_target;
  update public.customers set archived_at = coalesce(archived_at, now()), merged_into_id = p_target, merged_at = now() where id = p_source;
  return v_id;
end $$;

-- ================================================================ RLS, grants, hardening
alter table public.customer_aliases enable row level security; alter table public.customer_aliases force row level security;
alter table public.customer_merges  enable row level security; alter table public.customer_merges  force row level security;
revoke all on public.customer_aliases, public.customer_merges, public.customer_duplicate_names from anon, authenticated;
grant all on public.customer_aliases, public.customer_merges, public.customer_duplicate_names to service_role;
grant select on public.customer_aliases, public.customer_merges, public.customer_duplicate_names to authenticated;
create policy customer_aliases_select on public.customer_aliases for select to authenticated using (public.is_active_user());
create policy customer_merges_select  on public.customer_merges  for select to authenticated using (public.is_active_user());

revoke all on function public.customer_merges_immutable(), public.customers_alias_guard() from public, anon, authenticated;
revoke all on function public.customer_for_phone(text), public.merge_customers(uuid, uuid, text, uuid) from public, anon;
grant execute on function public.customer_for_phone(text), public.merge_customers(uuid, uuid, text, uuid) to authenticated, service_role;

-- ROLLBACK (manual, only if no merge has been done): restore orders_attach_customer from 20261219000100, drop the view, the three functions,
-- the two triggers on customers and the guard, tables customer_merges and customer_aliases, and the three added columns on customers.
