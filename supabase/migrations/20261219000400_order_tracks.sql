-- Increment 4a: separate PAYMENT and DELIVERY tracks on an order, and COD reconciliation.
-- Additive: the existing order status (new -> ... -> completed/cancelled) keeps working exactly as before.
--
-- Payment track:  bank transfer: awaiting_verification -> paid        (a transfer must be verified before dispatch)
--                 cash on delivery: cod_expected -> cod_collected -> cod_remitted   (remitted = the courier paid it to us)
-- Delivery track: not_shipped -> in_transit (on dispatch) -> delivered | failed (failed can be retried)
-- Who: staff and admins verify transfers and record delivery; only admins record COD remittances.
-- Existing orders are backfilled to the state they are already in (paid = verified; completed = delivered).
-- Rollback: see the bottom.

create type public.payment_status  as enum ('awaiting_verification', 'paid', 'cod_expected', 'cod_collected', 'cod_remitted');
create type public.delivery_status as enum ('not_shipped', 'in_transit', 'delivered', 'failed');
create sequence public.remittance_number_seq;

-- A batch of COD money the courier paid to us. Immutable: a mistake is corrected with a new, explained entry, not by editing.
create table public.cod_remittances (
  id             uuid primary key default gen_random_uuid(),
  display_id     text not null unique,                      -- REM-000001
  client_key     uuid not null unique,                      -- a double-click or retry cannot record it twice
  reference      text not null check (char_length(btrim(reference)) between 1 and 120),   -- courier statement / bank reference
  received_on    date not null,
  expected_minor bigint not null check (expected_minor >= 0),   -- sum of the order totals in this batch
  received_minor bigint not null check (received_minor >= 0),   -- what actually arrived
  variance_minor bigint generated always as (received_minor - expected_minor) stored,
  note           text check (char_length(note) <= 500),
  currency_code  char(3) not null,
  created_by     uuid references public.profiles (id) default auth.uid(),
  created_at     timestamptz not null default now(),
  check (variance_minor = 0 or char_length(btrim(coalesce(note, ''))) > 0)   -- an unexplained difference is not accepted
);

alter table public.orders
  add column payment_status       public.payment_status,
  add column payment_reference    text check (char_length(payment_reference) <= 120),   -- bank slip / transfer reference
  add column payment_verified_at  timestamptz,
  add column payment_verified_by  uuid references public.profiles (id),
  add column delivery_status      public.delivery_status,
  add column delivered_at         timestamptz,
  add column delivery_note        text check (char_length(delivery_note) <= 300),
  add column cod_remittance_id    uuid references public.cod_remittances (id);

-- backfill from what each order already is (user triggers off so nothing else fires or is audited as a user edit)
alter table public.orders disable trigger user;
update public.orders set
  payment_status = case when payment_type = 'paid' then 'paid'::public.payment_status
                        when cod_collected_at is not null then 'cod_collected' else 'cod_expected' end,
  payment_verified_at = case when payment_type = 'paid' then created_at end,
  delivery_status = case status when 'dispatched' then 'in_transit' when 'completed' then 'delivered' else 'not_shipped' end::public.delivery_status,
  delivered_at = case when status = 'completed' then completed_at end;
alter table public.orders enable trigger user;

alter table public.orders
  alter column payment_status set not null, alter column delivery_status set not null,
  add check ((payment_type = 'paid' and payment_status in ('awaiting_verification', 'paid'))
          or (payment_type = 'cod'  and payment_status in ('cod_expected', 'cod_collected', 'cod_remitted'))),
  add check ((payment_status = 'paid') = (payment_verified_at is not null)),
  add check ((payment_status = 'cod_remitted') = (cod_remittance_id is not null)),
  add check ((delivery_status = 'delivered') = (delivered_at is not null));
create index orders_payment_status_idx  on public.orders (payment_status) where status <> 'cancelled';
create index orders_remittance_idx      on public.orders (cod_remittance_id);

-- ================================================================ the existing update guard, plus the bypass for track writes
create or replace function public.orders_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_open int; v_pending int;
begin
  -- Payment/delivery bookkeeping done by the track functions below (and nothing else) may touch finished orders,
  -- but only these columns: totals, prices and items are never recomputed by it.
  if current_setting('app.track_write', true) = 'on' then
    if (to_jsonb(new) - 'payment_status' - 'payment_reference' - 'payment_verified_at' - 'payment_verified_by' - 'delivery_status' - 'delivered_at' - 'delivery_note' - 'cod_remittance_id' - 'updated_at')
       is distinct from
       (to_jsonb(old) - 'payment_status' - 'payment_reference' - 'payment_verified_at' - 'payment_verified_by' - 'delivery_status' - 'delivered_at' - 'delivery_note' - 'cod_remittance_id' - 'updated_at') then
      raise exception 'Only payment and delivery details can be changed here.' using errcode = '23514', hint = 'user';
    end if;
    return new;
  end if;
  if new.id <> old.id or new.display_id <> old.display_id then
    raise exception 'The order ID cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.ordered_date <> old.ordered_date then
    raise exception 'The ordered date is set once and cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.currency_code <> old.currency_code or new.currency_minor_digits <> old.currency_minor_digits then
    raise exception 'The order currency cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if new.pricing_mode <> old.pricing_mode or new.margin_percent <> old.margin_percent then
    raise exception 'The pricing mode and margin of a saved order cannot be changed.' using errcode = '23514', hint = 'user';
  end if;
  if old.status in ('completed', 'cancelled') then
    raise exception 'A % order cannot be changed.', old.status using errcode = '23514', hint = 'user';
  end if;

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
    new.completed_at := old.completed_at;
    new.cancelled_at := old.cancelled_at;
    if new.cancel_reason is distinct from old.cancel_reason then
      raise exception 'A cancel reason can only be given when cancelling.' using errcode = '23514', hint = 'user';
    end if;
  end if;

  if new.cod_collected_at is distinct from old.cod_collected_at and new.payment_type <> 'cod' then
    raise exception 'Only COD orders have cash collection.' using errcode = '23514', hint = 'user';
  end if;

  -- a cancelled order keeps the totals it had; otherwise courier, margin and total are derived here
  if new.status = 'cancelled' then
    new.order_total_minor := old.order_total_minor; new.margin_minor := old.margin_minor; new.courier_charge_minor := old.courier_charge_minor;
  else
    new := public.orders_price(new, old, false);
  end if;
  return new;
end $$;
-- ================================================================ new orders start in the right state
create function public.orders_tracks_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.payment_status := case new.payment_type when 'paid' then 'awaiting_verification' else 'cod_expected' end;
  new.payment_reference := null; new.payment_verified_at := null; new.payment_verified_by := null;
  new.delivery_status := 'not_shipped'; new.delivered_at := null; new.delivery_note := null; new.cod_remittance_id := null;
  return new;
end $$;
create trigger orders_a2_tracks_insert before insert on public.orders for each row execute function public.orders_tracks_insert();

-- ================================================================ keeps the tracks in step with ordinary edits
create function public.orders_tracks_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('app.track_write', true) = 'on' then return new; end if;     -- the track functions manage their own columns

  if new.payment_type <> old.payment_type then
    if old.payment_status not in ('awaiting_verification', 'cod_expected') then
      raise exception 'Payment has already been recorded on this order, so its payment type cannot be changed.' using errcode = '23514', hint = 'user';
    end if;
    new.payment_status := case new.payment_type when 'paid' then 'awaiting_verification' else 'cod_expected' end;
  end if;

  if new.cod_collected_at is distinct from old.cod_collected_at and new.payment_type = 'cod' then
    if old.payment_status = 'cod_remitted' then
      raise exception 'The courier has already paid this COD amount to you, so it cannot be un-collected.' using errcode = '23514', hint = 'user';
    end if;
    new.payment_status := case when new.cod_collected_at is null then 'cod_expected' else 'cod_collected' end;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'dispatched' then
      if new.payment_type = 'paid' and new.payment_status <> 'paid' then
        raise exception 'Verify the bank transfer before dispatching this order.' using errcode = '23514', hint = 'user';
      end if;
      new.delivery_status := 'in_transit'; new.delivered_at := null;
    elsif new.status = 'completed' and new.delivery_status = 'in_transit' then
      new.delivery_status := 'delivered'; new.delivered_at := now();
    end if;
  end if;
  return new;
end $$;
create trigger orders_a2_tracks_update before update on public.orders for each row execute function public.orders_tracks_update();

-- ================================================================ payment track
-- Staff or admin confirms the money arrived. The reference (slip number / bank reference) is required so it can be traced.
create function public.verify_payment(p_order uuid, p_reference text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reference, ''))) = 0 then raise exception 'Enter the bank reference or slip number so this payment can be traced.' using errcode = '23514', hint = 'user'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'That order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if o.status = 'cancelled' then raise exception 'This order is cancelled.' using errcode = '23514', hint = 'user'; end if;
  if o.payment_type <> 'paid' then raise exception 'Only bank-transfer orders are verified. A COD order is paid on delivery.' using errcode = '23514', hint = 'user'; end if;
  if o.payment_status = 'paid' then raise exception 'This payment is already verified.' using errcode = '23514', hint = 'user'; end if;
  perform set_config('app.track_write', 'on', true);
  update public.orders set payment_status = 'paid', payment_reference = btrim(p_reference), payment_verified_at = now(), payment_verified_by = auth.uid() where id = p_order;
  perform set_config('app.track_write', 'off', true);
end $$;

-- Admin undoes a verification that was recorded by mistake. Not possible once the order has been dispatched.
create function public.reopen_payment_verification(p_order uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if not public.is_admin() then raise exception 'Only an administrator can undo a payment verification.' using errcode = '42501', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter a reason.' using errcode = '23514', hint = 'user'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'That order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if o.payment_type <> 'paid' or o.payment_status <> 'paid' then raise exception 'This order has no verified bank transfer.' using errcode = '23514', hint = 'user'; end if;
  if o.status in ('dispatched', 'completed', 'cancelled') then raise exception 'This order has already left the shop, so its payment cannot be reopened.' using errcode = '23514', hint = 'user'; end if;
  perform set_config('app.track_write', 'on', true);
  update public.orders set payment_status = 'awaiting_verification', payment_verified_at = null, payment_verified_by = null,
         payment_reference = null where id = p_order;
  perform set_config('app.track_write', 'off', true);
  insert into public.audit_log (actor_id, action, table_name, row_id, new_data)
    values (auth.uid(), 'update', 'orders', p_order::text, jsonb_build_object('event', 'payment_verification_reopened', 'reason', btrim(p_reason), 'was_reference', o.payment_reference));
end $$;

-- Admin records a batch of COD money the courier paid us. Every order must be collected and not yet remitted.
-- received is what actually arrived; a difference (courier fee, short payment) must be explained.
create function public.record_cod_remittance(p_orders uuid[], p_reference text, p_received_on date, p_received_minor bigint, p_note text, p_client_key uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; s record; o record; v_expected bigint := 0; v_n int := 0; v_ids uuid[];
begin
  if not public.is_admin() then raise exception 'Only an administrator can record COD remittances.' using errcode = '42501', hint = 'user'; end if;
  if p_client_key is null then raise exception 'Missing duplicate-protection key.' using errcode = '23514', hint = 'user'; end if;
  select id into v_id from public.cod_remittances where client_key = p_client_key;
  if found then return v_id; end if;
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_orders, '{}')) x;
  if v_ids is null or cardinality(v_ids) = 0 then raise exception 'Choose the COD orders this payment covers.' using errcode = '23514', hint = 'user'; end if;
  if cardinality(v_ids) > 200 then raise exception 'Record up to 200 orders at a time.' using errcode = '23514', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reference, ''))) = 0 then raise exception 'Enter the courier statement or bank reference.' using errcode = '23514', hint = 'user'; end if;
  select currency_code, timezone into s from public.app_settings;
  if p_received_on is null or p_received_on > (now() at time zone s.timezone)::date then raise exception 'Enter a valid date that is not in the future.' using errcode = '23514', hint = 'user'; end if;
  if p_received_minor is null or p_received_minor < 0 then raise exception 'Enter the amount you actually received.' using errcode = '23514', hint = 'user'; end if;
  for o in select * from public.orders where id = any (v_ids) order by display_id for update loop
    if o.payment_type <> 'cod' or o.payment_status <> 'cod_collected' or o.status = 'cancelled' then
      raise exception '% is not a collected COD order waiting for payment from the courier.', o.display_id using errcode = '23514', hint = 'user';
    end if;
    v_expected := v_expected + o.order_total_minor; v_n := v_n + 1;
  end loop;
  if v_n <> cardinality(v_ids) then raise exception 'One of those orders does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if p_received_minor <> v_expected and char_length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'The amount received differs from the order totals. Add a note explaining the difference (e.g. courier fee).' using errcode = '23514', hint = 'user';
  end if;
  insert into public.cod_remittances (display_id, client_key, reference, received_on, expected_minor, received_minor, note, currency_code)
  values ('REM-' || lpad(nextval('public.remittance_number_seq')::text, 6, '0'), p_client_key, btrim(p_reference), p_received_on, v_expected, p_received_minor, nullif(btrim(p_note), ''), s.currency_code)
  returning id into v_id;
  perform set_config('app.track_write', 'on', true);
  update public.orders set payment_status = 'cod_remitted', cod_remittance_id = v_id where id = any (v_ids);
  perform set_config('app.track_write', 'off', true);
  return v_id;
end $$;

-- ================================================================ delivery track
-- to: 'delivered' | 'failed' | 'in_transit' (retry after a failed attempt)
create function public.set_delivery(p_order uuid, p_to text, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'That order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if o.status not in ('dispatched', 'completed') then raise exception 'Only a dispatched order can be marked delivered or failed.' using errcode = '23514', hint = 'user'; end if;
  if p_to = 'delivered' and o.delivery_status in ('in_transit', 'failed') then
    perform set_config('app.track_write', 'on', true);
    update public.orders set delivery_status = 'delivered', delivered_at = now(), delivery_note = nullif(btrim(p_note), '') where id = p_order;
  elsif p_to = 'failed' and o.delivery_status = 'in_transit' then
    if char_length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Enter why the delivery failed (e.g. nobody home, wrong address).' using errcode = '23514', hint = 'user'; end if;
    perform set_config('app.track_write', 'on', true);
    update public.orders set delivery_status = 'failed', delivery_note = btrim(p_note) where id = p_order;
  elsif p_to = 'in_transit' and o.delivery_status = 'failed' then
    perform set_config('app.track_write', 'on', true);
    update public.orders set delivery_status = 'in_transit', delivery_note = nullif(btrim(p_note), '') where id = p_order;
  else
    raise exception 'This delivery is % and cannot be set to %.', replace(o.delivery_status::text, '_', ' '), replace(coalesce(p_to, '?'), '_', ' ') using errcode = '23514', hint = 'user';
  end if;
  perform set_config('app.track_write', 'off', true);
end $$;

-- ================================================================ safety: immutable remittances, RLS, grants
create function public.cod_remittances_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'A recorded COD remittance cannot be changed or removed. Record a new, explained entry instead.' using errcode = '23514', hint = 'user'; end $$;
create trigger cod_remittances_no_change before update or delete on public.cod_remittances for each row execute function public.cod_remittances_immutable();
create trigger cod_remittances_audit after insert on public.cod_remittances for each row execute function public.audit_row();

alter table public.cod_remittances enable row level security;
alter table public.cod_remittances force row level security;
revoke all on public.cod_remittances from anon, authenticated;
grant select on public.cod_remittances to authenticated;
grant all on public.cod_remittances to service_role;
create policy cod_remittances_select on public.cod_remittances for select to authenticated using (public.is_active_user());

revoke all on function public.orders_tracks_insert(), public.orders_tracks_update(), public.cod_remittances_immutable() from public, anon, authenticated;
revoke all on function public.verify_payment(uuid, text), public.reopen_payment_verification(uuid, text),
  public.record_cod_remittance(uuid[], text, date, bigint, text, uuid), public.set_delivery(uuid, text, text) from public, anon;
grant execute on function public.verify_payment(uuid, text), public.reopen_payment_verification(uuid, text),
  public.record_cod_remittance(uuid[], text, date, bigint, text, uuid), public.set_delivery(uuid, text, text) to authenticated, service_role;

-- Rollback (manual, before any real use): drop the four functions and the two triggers above, drop table cod_remittances,
-- drop the added columns from orders, drop the two enum types and the sequence, and restore orders_before_update from 20261212000800.
