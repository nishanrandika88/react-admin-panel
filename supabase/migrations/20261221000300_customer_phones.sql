-- Several contact numbers per customer.
--
-- A customer keeps ONE main mobile number (customers.phone; it is what makes a returning customer recognisable) plus any number of OTHER
-- numbers (a second SIM, WhatsApp, a family member who orders for them). The other numbers live in customer_aliases, the table merging
-- already uses, so the lookup for a typed number finds the customer through any of them.
--
--   kind = 'merged'  a number that came from merging a duplicate customer (history; cannot be removed)
--   kind = 'added'   a number added here; it can be removed again
--
-- A number can belong to one customer only: it may not be another live customer's main number or another customer's extra number.
alter table public.customer_aliases
  add column label text check (label is null or char_length(btrim(label)) between 1 and 30),
  add column kind  text not null default 'merged' check (kind in ('merged', 'added')),
  add column created_by uuid references public.profiles (id);

-- only numbers added by hand can be removed
create or replace function public.customer_aliases_no_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.kind = 'added' then return old; end if;
  raise exception 'A customer merge record cannot be changed or removed.' using errcode = '23514', hint = 'user';
end $$;
drop trigger customer_aliases_no_delete on public.customer_aliases;
create trigger customer_aliases_no_delete before delete on public.customer_aliases for each row execute function public.customer_aliases_no_delete();

create function public.add_customer_phone(p_customer uuid, p_phone text, p_label text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare c public.customers; v_key text; v_phone text := btrim(coalesce(p_phone, '')); v_label text := nullif(btrim(coalesce(p_label, '')), ''); o record; v_n int;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if v_phone !~ '^\+?[0-9 ()-]{7,20}$' or char_length(regexp_replace(v_phone, '\D', '', 'g')) not between 7 and 15 then
    raise exception 'Enter 7 to 15 digits. A leading + is fine.' using errcode = '23514', hint = 'user'; end if;
  if v_label is not null and char_length(v_label) > 30 then raise exception 'The label can be up to 30 characters.' using errcode = '23514', hint = 'user'; end if;
  select * into c from public.customers where id = p_customer for update;
  if c.id is null then raise exception 'That customer does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if c.archived_at is not null then raise exception 'Reactivate this customer before adding numbers.' using errcode = '23514', hint = 'user'; end if;
  v_key := public.phone_key(v_phone);
  if v_key = c.phone_key then raise exception 'That is already this customer''s main number.' using errcode = '23505', hint = 'user'; end if;
  select display_id, name into o from public.customers where phone_key = v_key and archived_at is null and id <> c.id;
  if found then raise exception 'That number belongs to % (%).', o.display_id, o.name using errcode = '23505', hint = 'user'; end if;
  select cu.display_id, cu.name, a.customer_id into o from public.customer_aliases a join public.customers cu on cu.id = a.customer_id where a.phone_key = v_key;
  if found then
    if o.customer_id = c.id then raise exception 'This customer already has that number.' using errcode = '23505', hint = 'user'; end if;
    raise exception 'That number belongs to % (%).', o.display_id, o.name using errcode = '23505', hint = 'user';
  end if;
  select count(*) into v_n from public.customer_aliases where customer_id = c.id and kind = 'added';
  if v_n >= 5 then raise exception 'A customer can have up to 5 other numbers.' using errcode = '23514', hint = 'user'; end if;
  insert into public.customer_aliases (phone_key, phone, customer_id, label, kind, created_by) values (v_key, v_phone, c.id, v_label, 'added', auth.uid());
  insert into public.audit_log (actor_id, table_name, row_id, action, new_data)
    values (auth.uid(), 'customer_phones', c.id::text, 'insert', jsonb_build_object('customer', c.display_id, 'phone', v_phone, 'label', v_label));
  return v_key;
end $$;

create function public.remove_customer_phone(p_phone_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.customer_aliases;
begin
  if not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select * into a from public.customer_aliases where phone_key = p_phone_key for update;
  if a.phone_key is null then raise exception 'That number is not on file.' using errcode = 'P0002', hint = 'user'; end if;
  if a.kind <> 'added' then raise exception 'A number that came from a merge cannot be removed.' using errcode = '23514', hint = 'user'; end if;
  delete from public.customer_aliases where phone_key = p_phone_key;
  insert into public.audit_log (actor_id, table_name, row_id, action, old_data)
    values (auth.uid(), 'customer_phones', a.customer_id::text, 'update', jsonb_build_object('removed_phone', a.phone, 'label', a.label));
end $$;

revoke all on function public.customer_aliases_no_delete() from public, anon, authenticated;
revoke all on function public.add_customer_phone(uuid, text, text), public.remove_customer_phone(text) from public, anon;
grant execute on function public.add_customer_phone(uuid, text, text), public.remove_customer_phone(text) to authenticated, service_role;
