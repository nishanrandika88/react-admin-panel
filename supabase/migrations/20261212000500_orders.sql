-- Phase 4: order management. Parent `orders` + child `order_items`.
-- Staff and admin: read, create, update. Nobody: delete (orders and items are cancelled, never removed).
-- Integrity lives here, not in the browser: totals, IDs, line numbers, size/colour constraint, status
-- transitions, locking after completion/cancellation and audit are all enforced by triggers.
--
-- Total rule (docs/PLAN.md §5, recorded in docs/DECISIONS.md):
--   items_total = sum(price) of items whose status <> 'cancelled'
--   order_total = items_total + courier_charge
-- A cancelled order keeps the totals it had when it was cancelled.

create type public.order_status  as enum ('new', 'in_progress', 'ready', 'dispatched', 'completed', 'cancelled');
create type public.item_status   as enum ('todo', 'done', 'cancelled');
create type public.payment_type  as enum ('paid', 'cod');
create type public.design_source as enum ('custom', 'in_store');

create sequence public.order_number_seq;

-- ---------------------------------------------------------------- orders
create table public.orders (
  id                  uuid primary key default gen_random_uuid(),
  display_id          text not null unique,                                  -- ORD-000123, set by trigger, immutable
  ordered_date        date not null default current_date,                    -- set once at creation, immutable
  customer_name       text not null check (char_length(btrim(customer_name)) between 1 and 120),
  address             text not null check (char_length(btrim(address)) between 1 and 400),
  contact_number      text not null check (
                        contact_number ~ '^\+?[0-9 ()-]{7,20}$'
                        and char_length(regexp_replace(contact_number, '\D', '', 'g')) between 7 and 15),
  courier_charge_minor bigint not null default 0 check (courier_charge_minor between 0 and 10000000000),
  payment_type        public.payment_type not null,
  tracking_number     text check (tracking_number is null or char_length(btrim(tracking_number)) between 1 and 80),
  note                text check (char_length(note) <= 1000),
  status              public.order_status not null default 'new',
  cod_collected_at    timestamptz,                                           -- COD cash received; required to complete a COD order
  completed_at        timestamptz,                                           -- set by trigger only
  cancelled_at        timestamptz,                                           -- set by trigger only
  cancel_reason       text check (char_length(cancel_reason) <= 400),
  currency_code       char(3) not null,                                      -- snapshot of app_settings at creation
  currency_minor_digits smallint not null,
  items_total_minor   bigint not null default 0 check (items_total_minor >= 0),
  order_total_minor   bigint not null default 0 check (order_total_minor >= 0),
  created_by          uuid references public.profiles (id) default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (order_total_minor = items_total_minor + courier_charge_minor),
  check ((status = 'completed') = (completed_at is not null)),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check (status <> 'cancelled' or char_length(btrim(coalesce(cancel_reason, ''))) > 0),
  check (payment_type = 'cod' or cod_collected_at is null),
  check (status not in ('dispatched', 'completed') or tracking_number is not null)
);
create index orders_status_idx   on public.orders (status, ordered_date desc);
create index orders_date_idx     on public.orders (ordered_date desc, created_at desc);
create index orders_customer_idx on public.orders (lower(customer_name));
create index orders_phone_idx    on public.orders (contact_number);

-- ---------------------------------------------------------------- order_items
create table public.order_items (
  id            uuid primary key default gen_random_uuid(),
  order_id      uuid not null references public.orders (id),
  line_no       int  not null check (line_no > 0),                           -- "item number"; never reused or renumbered
  style_id      uuid not null references public.product_styles (id),
  audience      public.size_audience not null,                               -- adult / kids: picks the size chart
  color_id      uuid not null references public.colors (id),
  size_label    text not null check (char_length(btrim(size_label)) between 1 and 12),
  price_minor   bigint not null check (price_minor between 0 and 10000000000),
  design_option text check (char_length(design_option) <= 120),
  design_id     text check (char_length(design_id) <= 60),
  design_source public.design_source not null,
  status        public.item_status not null default 'todo',
  done_at       timestamptz,
  cancelled_at  timestamptz,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (order_id, line_no),
  check ((status = 'done') = (done_at is not null)),
  check ((status = 'cancelled') = (cancelled_at is not null))
);
create index order_items_style_idx on public.order_items (style_id);
create index order_items_color_idx on public.order_items (color_id);
create index order_items_open_idx  on public.order_items (order_id) where status <> 'cancelled';

-- ---------------------------------------------------------------- transition rules (single source of truth)
create function public.order_transition_allowed(p_from public.order_status, p_to public.order_status) returns boolean
language sql immutable as $$
  select (p_from, p_to) in (
    ('new', 'in_progress'), ('new', 'cancelled'),
    ('in_progress', 'ready'), ('in_progress', 'cancelled'),
    ('ready', 'in_progress'), ('ready', 'dispatched'), ('ready', 'cancelled'),
    ('dispatched', 'completed'), ('dispatched', 'cancelled'))
$$;

-- ---------------------------------------------------------------- orders triggers
create function public.orders_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select currency_code, currency_minor_digits, timezone into s from public.app_settings;
  new.display_id := 'ORD-' || lpad(nextval('public.order_number_seq')::text, 6, '0');
  new.currency_code := s.currency_code;
  new.currency_minor_digits := s.currency_minor_digits;
  if new.ordered_date > (now() at time zone s.timezone)::date then
    raise exception 'The ordered date cannot be in the future.' using errcode = '23514', hint = 'user';
  end if;
  -- creation always starts clean, whatever the client sent
  new.status := 'new'; new.completed_at := null; new.cancelled_at := null; new.cancel_reason := null;
  new.cod_collected_at := null; new.items_total_minor := 0;
  new.order_total_minor := new.courier_charge_minor;
  return new;
end $$;
create trigger orders_a_before_insert before insert on public.orders
  for each row execute function public.orders_before_insert();

create function public.orders_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_open int; v_pending int;
begin
  -- immutable columns
  if new.id <> old.id or new.display_id <> old.display_id then
    raise exception 'The order ID cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.ordered_date <> old.ordered_date then
    raise exception 'The ordered date is set once and cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.currency_code <> old.currency_code or new.currency_minor_digits <> old.currency_minor_digits then
    raise exception 'The order currency cannot be changed.' using errcode = '23514', hint = 'user';
  end if;

  -- finished orders are read-only
  if old.status in ('completed', 'cancelled') then
    raise exception 'A % order cannot be changed.', old.status using errcode = '23514', hint = 'user';
  end if;

  -- status transition
  if new.status <> old.status then
    if not public.order_transition_allowed(old.status, new.status) then
      raise exception 'An order cannot move from % to %.', replace(old.status::text, '_', ' '), replace(new.status::text, '_', ' ')
        using errcode = '23514', hint = 'user';
    end if;
    select count(*) filter (where status <> 'cancelled'), count(*) filter (where status = 'todo')
      into v_open, v_pending from public.order_items where order_id = new.id;
    if new.status in ('in_progress', 'ready') and v_open = 0 then
      raise exception 'Add at least one item before starting this order.' using errcode = '23514', hint = 'user';
    end if;
    if new.status = 'ready' and v_pending > 0 then
      raise exception 'Every item must be Done before the order is Ready (% still To Do).', v_pending using errcode = '23514', hint = 'user';
    end if;
    if new.status = 'dispatched' and coalesce(btrim(new.tracking_number), '') = '' then
      raise exception 'Enter the courier tracking / consignment number before dispatching.' using errcode = '23514', hint = 'user';
    end if;
    if new.status = 'completed' then
      if new.payment_type = 'cod' and new.cod_collected_at is null then
        raise exception 'Mark the COD cash as collected before completing this order.' using errcode = '23514', hint = 'user';
      end if;
      new.completed_at := now();
    end if;
    if new.status = 'cancelled' then
      if char_length(btrim(coalesce(new.cancel_reason, ''))) = 0 then
        raise exception 'Enter a reason for cancelling.' using errcode = '23514', hint = 'user';
      end if;
      new.cancelled_at := now();
    end if;
  else
    -- clients cannot set these without a transition
    new.completed_at := old.completed_at;
    new.cancelled_at := old.cancelled_at;
    if new.cancel_reason is distinct from old.cancel_reason then
      raise exception 'A cancel reason can only be given when cancelling.' using errcode = '23514', hint = 'user';
    end if;
  end if;

  if new.cod_collected_at is distinct from old.cod_collected_at and new.payment_type <> 'cod' then
    raise exception 'Only COD orders have cash collection.' using errcode = '23514', hint = 'user';
  end if;

  -- derived total; items_total is maintained by the item trigger
  new.order_total_minor := new.items_total_minor + new.courier_charge_minor;
  return new;
end $$;
create trigger orders_b_before_update before update on public.orders
  for each row execute function public.orders_before_update();

-- cancelling an order cancels its open items (history stays; totals stay frozen)
create function public.orders_after_cancel() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.order_items set status = 'cancelled', cancelled_at = now()
   where order_id = new.id and status <> 'cancelled';
  return null;
end $$;
create trigger orders_c_after_cancel after update of status on public.orders
  for each row when (new.status = 'cancelled' and old.status <> 'cancelled')
  execute function public.orders_after_cancel();

-- ---------------------------------------------------------------- order_items triggers
create function public.order_items_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_status public.order_status;
begin
  select status into v_status from public.orders where id = new.order_id for update;   -- serialises line numbers and transitions
  if not found then raise exception 'Order not found.' using errcode = '23503'; end if;
  if v_status not in ('new', 'in_progress') then
    raise exception 'Items cannot be added to a % order.', replace(v_status::text, '_', ' ') using errcode = '23514', hint = 'user';
  end if;
  select coalesce(max(line_no), 0) + 1 into new.line_no from public.order_items where order_id = new.order_id;
  new.status := 'todo'; new.done_at := null; new.cancelled_at := null;
  return new;
end $$;
create trigger order_items_a_before_insert before insert on public.order_items
  for each row execute function public.order_items_before_insert();

-- The catalog constraint, enforced server side whenever style / group / size / colour is set or changed.
create function public.order_items_check_catalog() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.status = 'cancelled' then return new; end if;
  if tg_op = 'UPDATE'
     and new.style_id = old.style_id and new.audience = old.audience
     and new.size_label = old.size_label and new.color_id = old.color_id then
    return new;                                  -- price/design edits on an older item do not re-check the catalog
  end if;
  if not exists (select 1 from public.offered_sizes(new.style_id, new.audience) o where lower(o.size_label) = lower(new.size_label)) then
    raise exception 'Size % is not offered for this style and group. Check the catalog.', new.size_label using errcode = '23514', hint = 'user';
  end if;
  if not exists (
    select 1 from public.style_colors sc
      join public.colors c on c.id = sc.color_id and c.archived_at is null
      join public.product_styles s on s.id = sc.style_id and s.archived_at is null
     where sc.style_id = new.style_id and sc.color_id = new.color_id and sc.is_available) then
    raise exception 'That colour is not available for this style.' using errcode = '23514', hint = 'user';
  end if;
  return new;
end $$;
create trigger order_items_b_catalog before insert or update on public.order_items
  for each row execute function public.order_items_check_catalog();

create function public.order_items_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_status public.order_status; v_active int;
begin
  if new.id <> old.id or new.order_id <> old.order_id or new.line_no <> old.line_no then
    raise exception 'The item number and order cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  select status into v_status from public.orders where id = old.order_id for update;

  if v_status = 'cancelled' then
    -- the only allowed change is the cascade from cancelling the order
    if new.status = 'cancelled' and old.status <> 'cancelled' then
      new.cancelled_at := coalesce(new.cancelled_at, now()); new.done_at := null;
      return new;
    end if;
    raise exception 'The order is cancelled, so its items cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if v_status = 'completed' then
    raise exception 'The order is completed, so its items cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if old.status = 'cancelled' then
    raise exception 'A cancelled item cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if v_status in ('ready', 'dispatched') and (
       new.status is distinct from old.status or new.style_id <> old.style_id or new.audience <> old.audience
       or new.color_id <> old.color_id or new.size_label <> old.size_label or new.price_minor <> old.price_minor
       or new.design_option is distinct from old.design_option or new.design_id is distinct from old.design_id
       or new.design_source <> old.design_source) then
    raise exception 'Items cannot change on a % order. Move it back to In progress first.', v_status using errcode = '23514', hint = 'user';
  end if;

  if new.status <> old.status then
    if new.status = 'done' then new.done_at := now(); new.cancelled_at := null;
    elsif new.status = 'todo' then new.done_at := null; new.cancelled_at := null;
    elsif new.status = 'cancelled' then
      select count(*) into v_active from public.order_items where order_id = old.order_id and status <> 'cancelled' and id <> old.id;
      if v_active = 0 then
        raise exception 'This is the last open item. Cancel the whole order instead.' using errcode = '23514', hint = 'user';
      end if;
      new.cancelled_at := now(); new.done_at := null;
    end if;
  else
    new.done_at := old.done_at; new.cancelled_at := old.cancelled_at;
  end if;
  return new;
end $$;
create trigger order_items_c_before_update before update on public.order_items
  for each row execute function public.order_items_before_update();

-- keep orders.items_total_minor in step (security definer: clients have no UPDATE grant on that column)
create function public.order_items_recompute() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_order uuid := coalesce(new.order_id, old.order_id); v_sum bigint;
begin
  if (select status from public.orders where id = v_order) = 'cancelled' then return null; end if;   -- frozen
  select coalesce(sum(price_minor), 0) into v_sum from public.order_items where order_id = v_order and status <> 'cancelled';
  update public.orders set items_total_minor = v_sum where id = v_order and items_total_minor <> v_sum;
  return null;
end $$;
create trigger order_items_d_recompute after insert or update on public.order_items
  for each row execute function public.order_items_recompute();

-- ---------------------------------------------------------------- updated_at, audit, no delete
create trigger orders_updated_at      before update on public.orders      for each row execute function public.set_updated_at();
create trigger order_items_updated_at before update on public.order_items for each row execute function public.set_updated_at();
create trigger orders_audit      after insert or update on public.orders      for each row execute function public.audit_row();
create trigger order_items_audit after insert or update on public.order_items for each row execute function public.audit_row();

-- Make status changes in the audit trail explicit: 'cancel' for cancellations, 'transition' for other status
-- moves. Only the action label is new; the rest of audit_row is unchanged. (Tables without a status column are unaffected.)
create or replace function public.audit_row() returns trigger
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
    when (to_jsonb(new) ->> 'status') = 'cancelled' and (to_jsonb(old) ->> 'status') is distinct from 'cancelled' then 'cancel'
    when (to_jsonb(new) ->> 'status') is distinct from (to_jsonb(old) ->> 'status') then 'transition'
    else 'update' end;
  insert into public.audit_log (actor_id, table_name, row_id, action, old_data, new_data)
  values (v_actor, tg_table_name, to_jsonb(new) ->> 'id', v_action, v_old, v_new);
  return new;
end $$;
revoke all on function public.audit_row() from public, anon, authenticated;

-- ---------------------------------------------------------------- RLS and grants
alter table public.orders      enable row level security;
alter table public.orders      force row level security;
alter table public.order_items enable row level security;
alter table public.order_items force row level security;
revoke all on public.orders, public.order_items from anon, authenticated;
grant all on public.orders, public.order_items to service_role;
grant usage on sequence public.order_number_seq to service_role;

grant select on public.orders, public.order_items to authenticated;
-- Column grants: derived/system columns (id, display_id, totals, completed_at, cancelled_at, currency) are not client-writable.
grant insert (ordered_date, customer_name, address, contact_number, courier_charge_minor, payment_type, tracking_number, note)
  on public.orders to authenticated;
grant update (customer_name, address, contact_number, courier_charge_minor, payment_type, tracking_number, note,
              status, cod_collected_at, cancel_reason)
  on public.orders to authenticated;
grant insert (order_id, style_id, audience, color_id, size_label, price_minor, design_option, design_id, design_source)
  on public.order_items to authenticated;
grant update (style_id, audience, color_id, size_label, price_minor, design_option, design_id, design_source, status)
  on public.order_items to authenticated;

create policy orders_select on public.orders for select to authenticated using (public.is_active_user());
create policy orders_insert on public.orders for insert to authenticated with check (public.is_active_user());
create policy orders_update on public.orders for update to authenticated
  using (public.is_active_user()) with check (public.is_active_user());
create policy order_items_select on public.order_items for select to authenticated using (public.is_active_user());
create policy order_items_insert on public.order_items for insert to authenticated with check (public.is_active_user());
create policy order_items_update on public.order_items for update to authenticated
  using (public.is_active_user()) with check (public.is_active_user());

-- ---------------------------------------------------------------- save_order: create or edit atomically
-- p_order_id null  → create. Otherwise edit; p_expected_updated_at (if given) must match, so a stale form
--                    cannot silently overwrite someone else's change.
-- p_items: array of { id?, cancel?, style_id, audience, color_id, size_label, price_minor, design_option,
--          design_id, design_source }. Items with `id` are updated, without are added, `cancel: true` cancels
--          (never deletes). SECURITY INVOKER: RLS, column grants and every trigger above apply.
create function public.save_order(p_order_id uuid, p_order jsonb, p_items jsonb, p_expected_updated_at timestamptz default null)
returns uuid
language plpgsql set search_path = '' as $$
declare v_id uuid := p_order_id; i jsonb; v_item uuid; v_stamp timestamptz;
begin
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'Items must be a list.' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.orders (ordered_date, customer_name, address, contact_number, courier_charge_minor, payment_type, tracking_number, note)
    values (coalesce((p_order ->> 'ordered_date')::date, current_date), p_order ->> 'customer_name', p_order ->> 'address',
            p_order ->> 'contact_number', coalesce((p_order ->> 'courier_charge_minor')::bigint, 0),
            (p_order ->> 'payment_type')::public.payment_type, nullif(btrim(p_order ->> 'tracking_number'), ''), nullif(btrim(p_order ->> 'note'), ''))
    returning id into v_id;
    if jsonb_array_length(p_items) = 0 then
      raise exception 'Add at least one item.' using errcode = '23514', hint = 'user';
    end if;
  else
    select updated_at into v_stamp from public.orders where id = v_id for update;
    if not found then raise exception 'Order not found.' using errcode = 'P0002'; end if;
    if p_expected_updated_at is not null and v_stamp <> p_expected_updated_at then
      raise exception 'This order was changed by someone else. Reload it and try again.' using errcode = '40001', hint = 'user';
    end if;
    update public.orders set
      customer_name = p_order ->> 'customer_name', address = p_order ->> 'address', contact_number = p_order ->> 'contact_number',
      courier_charge_minor = (p_order ->> 'courier_charge_minor')::bigint,
      payment_type = (p_order ->> 'payment_type')::public.payment_type,
      tracking_number = nullif(btrim(p_order ->> 'tracking_number'), ''), note = nullif(btrim(p_order ->> 'note'), '')
     where id = v_id;
    if not found then raise exception 'You cannot edit this order.' using errcode = '42501'; end if;
  end if;

  for i in select * from jsonb_array_elements(p_items) loop
    v_item := nullif(i ->> 'id', '')::uuid;
    if v_item is null then
      if coalesce((i ->> 'cancel')::boolean, false) then continue; end if;      -- added then removed in the same edit
      insert into public.order_items (order_id, style_id, audience, color_id, size_label, price_minor, design_option, design_id, design_source)
      values (v_id, (i ->> 'style_id')::uuid, (i ->> 'audience')::public.size_audience, (i ->> 'color_id')::uuid,
              i ->> 'size_label', (i ->> 'price_minor')::bigint, nullif(btrim(i ->> 'design_option'), ''),
              nullif(btrim(i ->> 'design_id'), ''), (i ->> 'design_source')::public.design_source);
    elsif coalesce((i ->> 'cancel')::boolean, false) then
      update public.order_items set status = 'cancelled' where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
    else
      update public.order_items set
        style_id = (i ->> 'style_id')::uuid, audience = (i ->> 'audience')::public.size_audience, color_id = (i ->> 'color_id')::uuid,
        size_label = i ->> 'size_label', price_minor = (i ->> 'price_minor')::bigint,
        design_option = nullif(btrim(i ->> 'design_option'), ''), design_id = nullif(btrim(i ->> 'design_id'), ''),
        design_source = (i ->> 'design_source')::public.design_source
       where id = v_item and order_id = v_id;
      if not found then raise exception 'Item not found on this order.' using errcode = 'P0002'; end if;
    end if;
  end loop;
  return v_id;
end $$;
revoke all on function public.save_order(uuid, jsonb, jsonb, timestamptz) from public, anon;
grant execute on function public.save_order(uuid, jsonb, jsonb, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------- colours named by the business owner
-- White and Black are the two order colours the owner listed. Availability per style is NOT otherwise known,
-- so both are marked available for every existing style as a starting point; an admin can change this in the
-- Catalog page.
insert into public.colors (name) values ('White'), ('Black');
insert into public.style_colors (style_id, color_id)
select s.id, c.id from public.product_styles s cross join public.colors c where c.name in ('White', 'Black');
