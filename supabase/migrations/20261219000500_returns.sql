-- Increment 4b: returns, inspection and refunds.
-- A return is opened for an order that has been sent (customer sends it back, or a failed delivery comes back).
-- When the parcel arrives each piece is inspected and given a disposition:
--   restock = back on the shelf as a blank garment (only for pieces that were never printed)
--   scrap   = written off
--   hold    = set aside, not sellable and not counted as available (shows as "on hold" until someone decides)
-- Refunds are recorded separately by an admin, immutable, and can never exceed what the order was worth.
-- Who: staff and admins open and receive returns and resolve holds; only admins record refunds.
-- Rollback: see the bottom.

create type public.return_kind    as enum ('customer_return', 'failed_delivery');
create type public.return_status  as enum ('expected', 'received', 'cancelled');
create type public.disposition    as enum ('restock', 'scrap', 'hold');
create sequence public.return_number_seq;
create sequence public.refund_number_seq;

create table public.order_returns (
  id            uuid primary key default gen_random_uuid(),
  display_id    text not null unique,                                  -- RET-000001
  client_key    uuid not null unique,
  order_id      uuid not null references public.orders (id),
  kind          public.return_kind not null,
  status        public.return_status not null default 'expected',
  reason        text not null check (char_length(btrim(reason)) between 1 and 300),
  received_on   date,
  cancelled_at  timestamptz,
  cancel_reason text check (char_length(cancel_reason) <= 300),
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((status = 'received') = (received_on is not null)),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check (status <> 'cancelled' or char_length(btrim(coalesce(cancel_reason, ''))) > 0)
);
create index order_returns_order_idx  on public.order_returns (order_id);
create index order_returns_status_idx on public.order_returns (status, created_at desc);

create table public.return_lines (
  id            uuid primary key default gen_random_uuid(),
  return_id     uuid not null references public.order_returns (id),
  order_item_id uuid not null references public.order_items (id),
  stock_key     text,                                                  -- the blank garment this piece was, when it has one
  printed       boolean not null,                                      -- a printed piece cannot go back on the shelf as a blank
  disposition   public.disposition,                                    -- null until the parcel is inspected
  condition_note text check (char_length(condition_note) <= 300),
  hold_resolved_at timestamptz,
  hold_resolved_to public.disposition check (hold_resolved_to in ('restock', 'scrap')),
  hold_note     text check (char_length(hold_note) <= 300),
  restock_movement_id uuid unique references public.stock_movements (id),
  voided_at     timestamptz,                                           -- set when the return is cancelled
  created_at    timestamptz not null default now(),
  check ((hold_resolved_at is not null) = (hold_resolved_to is not null)),
  check (hold_resolved_at is null or disposition = 'hold')
);
create unique index return_lines_item_live_uq on public.return_lines (order_item_id) where voided_at is null;   -- a piece is returned once
create index return_lines_return_idx on public.return_lines (return_id);
create index return_lines_hold_idx   on public.return_lines (stock_key) where disposition = 'hold' and hold_resolved_at is null and voided_at is null;

create table public.order_refunds (
  id            uuid primary key default gen_random_uuid(),
  display_id    text not null unique,                                  -- RFD-000001
  client_key    uuid not null unique,
  order_id      uuid not null references public.orders (id),
  return_id     uuid references public.order_returns (id),
  amount_minor  bigint not null check (amount_minor > 0 and amount_minor <= 10000000000),
  reference     text not null check (char_length(btrim(reference)) between 1 and 120),   -- bank transfer reference
  refunded_on   date not null,
  note          text check (char_length(note) <= 300),
  currency_code char(3) not null,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now()
);
create index order_refunds_order_idx on public.order_refunds (order_id);

create function public.refunds_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'A recorded refund cannot be changed or removed. Record a new, explained entry instead.' using errcode = '23514', hint = 'user'; end $$;
create trigger order_refunds_no_change before update or delete on public.order_refunds for each row execute function public.refunds_immutable();
create trigger order_refunds_audit after insert on public.order_refunds for each row execute function public.audit_row();
create trigger order_returns_updated_at before update on public.order_returns for each row execute function public.set_updated_at();
create trigger order_returns_audit after insert or update on public.order_returns for each row execute function public.audit_row();
create trigger return_lines_audit after insert or update on public.return_lines for each row execute function public.audit_row();

-- ================================================================ helpers
create function public._return_assert_restock(p_line public.return_lines) returns void
language plpgsql set search_path = '' as $$
begin
  if p_line.printed or p_line.stock_key is null then
    raise exception 'A printed piece cannot go back on the shelf as a blank garment. Hold it or scrap it.' using errcode = '23514', hint = 'user';
  end if;
end $$;

-- put one returned blank garment back on the shelf (a +1 adjustment in the ledger, linked to the return line)
create function public._return_restock(p_line uuid, p_display text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare i public.order_items; v_move uuid; v_today date;
begin
  select oi.* into i from public.order_items oi join public.return_lines rl on rl.order_item_id = oi.id where rl.id = p_line;
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  insert into public.stock_movements (kind, movement_type, moved_on, quantity, reason, product_id, variant_id, color_id, gsm_id, fabric_id, size_id)
  values ('blank', 'adjustment', v_today, 1, 'Returned to stock: ' || p_display, i.product_id, i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id)
  returning id into v_move;
  return v_move;
end $$;

-- ================================================================ open a return
create function public.open_return(p_order uuid, p_kind public.return_kind, p_reason text, p_items uuid[], p_client_key uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_id uuid; v_ids uuid[]; i public.order_items; v_printed boolean; v_key text; v_n int := 0;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  if p_client_key is null then raise exception 'Missing duplicate-protection key.' using errcode = '23514', hint = 'user'; end if;
  select id into v_id from public.order_returns where client_key = p_client_key;
  if found then return v_id; end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter the reason for the return.' using errcode = '23514', hint = 'user'; end if;
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_items, '{}')) x;
  if v_ids is null or cardinality(v_ids) = 0 then raise exception 'Choose the items that are coming back.' using errcode = '23514', hint = 'user'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'That order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if o.status not in ('dispatched', 'completed') then raise exception 'Only an order that has been sent can have a return.' using errcode = '23514', hint = 'user'; end if;
  if p_kind = 'failed_delivery' and o.delivery_status <> 'failed' then raise exception 'Mark the delivery as failed on the order first.' using errcode = '23514', hint = 'user'; end if;
  insert into public.order_returns (display_id, client_key, order_id, kind, reason)
  values ('RET-' || lpad(nextval('public.return_number_seq')::text, 6, '0'), p_client_key, p_order, p_kind, btrim(p_reason)) returning id into v_id;
  for i in select * from public.order_items where id = any (v_ids) order by line_no loop
    if i.order_id <> p_order then raise exception 'One of those items is not on this order.' using errcode = '23514', hint = 'user'; end if;
    if i.status = 'cancelled' then raise exception 'Item % was cancelled, so it cannot be returned.', i.line_no using errcode = '23514', hint = 'user'; end if;
    if exists (select 1 from public.return_lines where order_item_id = i.id and voided_at is null) then
      raise exception 'Item % is already part of a return.', i.line_no using errcode = '23514', hint = 'user';
    end if;
    select coalesce(not pt.is_none, false) into v_printed from public.print_types pt where pt.id = i.print_type_id;
    v_printed := coalesce(v_printed, false);
    v_key := case when i.variant_id is not null then public.stock_key('blank', i.variant_id, i.color_id, i.gsm_id, i.fabric_id, i.size_id, null, null, null) end;
    insert into public.return_lines (return_id, order_item_id, stock_key, printed) values (v_id, i.id, v_key, v_printed);
    v_n := v_n + 1;
  end loop;
  if v_n <> cardinality(v_ids) then raise exception 'One of those items does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  return v_id;
end $$;

-- ================================================================ the parcel arrived: inspect every piece
-- p_lines: [{"line_id": uuid, "disposition": "restock|scrap|hold", "note": text}] covering every line of the return.
create function public.receive_return(p_return uuid, p_lines jsonb, p_received_on date) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.order_returns; l jsonb; rl public.return_lines; v_disp public.disposition; v_note text; v_seen int := 0; v_total int; v_today date; v_move uuid;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  select * into r from public.order_returns where id = p_return for update;
  if not found then raise exception 'That return does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'expected' then raise exception 'This return is already %.', r.status using errcode = '23514', hint = 'user'; end if;
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  if p_received_on is null or p_received_on > v_today then raise exception 'Enter a valid date that is not in the future.' using errcode = '23514', hint = 'user'; end if;
  select count(*) into v_total from public.return_lines where return_id = p_return and voided_at is null;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'Choose what to do with each item.' using errcode = '23514', hint = 'user'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    select * into rl from public.return_lines where id = (l ->> 'line_id')::uuid and return_id = p_return and voided_at is null for update;
    if not found then raise exception 'One of those items is not part of this return.' using errcode = '23514', hint = 'user'; end if;
    if rl.disposition is not null then raise exception 'An item was listed twice.' using errcode = '23514', hint = 'user'; end if;
    begin v_disp := (l ->> 'disposition')::public.disposition; exception when others then v_disp := null; end;
    if v_disp is null then raise exception 'Choose restock, scrap or hold for every item.' using errcode = '23514', hint = 'user'; end if;
    v_note := nullif(btrim(l ->> 'note'), '');
    if v_disp in ('scrap', 'hold') and v_note is null then raise exception 'Say why an item is scrapped or held (e.g. stained, wrong size sent).' using errcode = '23514', hint = 'user'; end if;
    if v_disp = 'restock' then perform public._return_assert_restock(rl); v_move := public._return_restock(rl.id, r.display_id); else v_move := null; end if;
    update public.return_lines set disposition = v_disp, condition_note = v_note, restock_movement_id = v_move where id = rl.id;
    v_seen := v_seen + 1;
  end loop;
  if v_seen <> v_total then raise exception 'Every item in the return must be inspected (% of % given).', v_seen, v_total using errcode = '23514', hint = 'user'; end if;
  update public.order_returns set status = 'received', received_on = p_received_on where id = p_return;
end $$;

-- ================================================================ decide what to do with a held piece
create function public.resolve_hold(p_line uuid, p_to public.disposition, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare rl public.return_lines; r public.order_returns; v_move uuid;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  if p_to = 'hold' then raise exception 'Choose restock or scrap.' using errcode = '23514', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Enter a note for the decision.' using errcode = '23514', hint = 'user'; end if;
  select * into rl from public.return_lines where id = p_line and voided_at is null for update;
  if not found then raise exception 'That item does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if rl.disposition is distinct from 'hold' or rl.hold_resolved_at is not null then raise exception 'That item is not on hold.' using errcode = '23514', hint = 'user'; end if;
  select * into r from public.order_returns where id = rl.return_id;
  if p_to = 'restock' then perform public._return_assert_restock(rl); v_move := public._return_restock(rl.id, r.display_id); end if;
  update public.return_lines set hold_resolved_at = now(), hold_resolved_to = p_to, hold_note = btrim(p_note), restock_movement_id = v_move where id = p_line;
end $$;

-- ================================================================ cancel a return that has not arrived
create function public.cancel_return(p_return uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.order_returns;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter a reason.' using errcode = '23514', hint = 'user'; end if;
  select * into r from public.order_returns where id = p_return for update;
  if not found then raise exception 'That return does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'expected' then raise exception 'Only a return that has not arrived can be cancelled.' using errcode = '23514', hint = 'user'; end if;
  update public.return_lines set voided_at = now() where return_id = p_return;
  update public.order_returns set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p_return;
end $$;

-- ================================================================ refunds (admin)
create function public.record_refund(p_order uuid, p_return uuid, p_amount_minor bigint, p_reference text, p_refunded_on date, p_note text, p_client_key uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_id uuid; v_done bigint; v_today date; r public.order_returns;
begin
  if not public.is_admin() then raise exception 'Only an administrator can record a refund.' using errcode = '42501', hint = 'user'; end if;
  if p_client_key is null then raise exception 'Missing duplicate-protection key.' using errcode = '23514', hint = 'user'; end if;
  select id into v_id from public.order_refunds where client_key = p_client_key;
  if found then return v_id; end if;
  if p_amount_minor is null or p_amount_minor <= 0 then raise exception 'Enter the amount refunded (more than 0).' using errcode = '23514', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reference, ''))) = 0 then raise exception 'Enter the bank reference of the refund so it can be traced.' using errcode = '23514', hint = 'user'; end if;
  select (now() at time zone timezone)::date into v_today from public.app_settings;
  if p_refunded_on is null or p_refunded_on > v_today then raise exception 'Enter a valid date that is not in the future.' using errcode = '23514', hint = 'user'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'That order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if o.payment_status not in ('paid', 'cod_collected', 'cod_remitted') then
    raise exception 'No money has been received for this order yet, so there is nothing to refund.' using errcode = '23514', hint = 'user';
  end if;
  if p_return is not null then
    select * into r from public.order_returns where id = p_return;
    if not found or r.order_id <> p_order then raise exception 'That return does not belong to this order.' using errcode = '23514', hint = 'user'; end if;
    if r.status = 'cancelled' then raise exception 'That return was cancelled.' using errcode = '23514', hint = 'user'; end if;
  end if;
  select coalesce(sum(amount_minor), 0) into v_done from public.order_refunds where order_id = p_order;
  if v_done + p_amount_minor > o.order_total_minor then
    raise exception 'Refunds would exceed the order total (already refunded %, order total %, in minor units).', v_done, o.order_total_minor using errcode = '23514', hint = 'user';
  end if;
  insert into public.order_refunds (display_id, client_key, order_id, return_id, amount_minor, reference, refunded_on, note, currency_code)
  values ('RFD-' || lpad(nextval('public.refund_number_seq')::text, 6, '0'), p_client_key, p_order, p_return, p_amount_minor, btrim(p_reference), p_refunded_on, nullif(btrim(p_note), ''), o.currency_code)
  returning id into v_id;
  return v_id;
end $$;

-- ================================================================ on hold in the availability view
create or replace view public.stock_availability with (security_invoker = true) as
with base as (
  select stock_key, kind, on_hand from public.stock_levels
  union all
  select stock_key, 'transfer', sum(quantity) from public.transfer_movements group by stock_key
), res as (
  select stock_key, (array_agg(kind))[1] as kind,
         coalesce(sum(quantity) filter (where status = 'reserved'), 0) as reserved,
         coalesce(sum(quantity) filter (where status = 'consumed'), 0) as consumed
    from public.stock_reservations group by stock_key
), inb as (
  select pl.stock_key, (array_agg(pl.kind))[1] as kind, sum(pl.quantity - pl.received_qty) as inbound
    from public.purchase_lines pl join public.purchase_orders po on po.id = pl.purchase_id
   where po.status in ('ordered', 'partly_received') group by pl.stock_key
), hld as (
  select stock_key, 'blank'::text as kind, count(*) as on_hold from public.return_lines
   where disposition = 'hold' and hold_resolved_at is null and voided_at is null and stock_key is not null group by stock_key
)
select k.stock_key, coalesce(b.kind, r.kind, i.kind, h.kind) as kind,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0))::bigint as on_hand,
       coalesce(r.reserved, 0)::bigint as reserved,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0) - coalesce(r.reserved, 0))::bigint as available,
       coalesce(i.inbound, 0)::bigint as inbound, coalesce(h.on_hold, 0)::bigint as on_hold
  from (select stock_key from base union select stock_key from res union select stock_key from inb union select stock_key from hld) k
  left join base b on b.stock_key = k.stock_key left join res r on r.stock_key = k.stock_key
  left join inb i on i.stock_key = k.stock_key left join hld h on h.stock_key = k.stock_key;

-- ================================================================ RLS, grants, hardening
alter table public.order_returns enable row level security;  alter table public.order_returns force row level security;
alter table public.return_lines  enable row level security;  alter table public.return_lines  force row level security;
alter table public.order_refunds enable row level security;  alter table public.order_refunds force row level security;
revoke all on public.order_returns, public.return_lines, public.order_refunds from anon, authenticated;
grant all on public.order_returns, public.return_lines, public.order_refunds to service_role;
grant select on public.order_returns, public.return_lines, public.order_refunds to authenticated;
create policy order_returns_select on public.order_returns for select to authenticated using (public.is_active_user());
create policy return_lines_select  on public.return_lines  for select to authenticated using (public.is_active_user());
create policy order_refunds_select on public.order_refunds for select to authenticated using (public.is_active_user());

revoke all on function public.refunds_immutable(), public._return_assert_restock(public.return_lines), public._return_restock(uuid, text) from public, anon, authenticated;
revoke all on function public.open_return(uuid, public.return_kind, text, uuid[], uuid), public.receive_return(uuid, jsonb, date), public.resolve_hold(uuid, public.disposition, text),
  public.cancel_return(uuid, text), public.record_refund(uuid, uuid, bigint, text, date, text, uuid) from public, anon;
grant execute on function public.open_return(uuid, public.return_kind, text, uuid[], uuid), public.receive_return(uuid, jsonb, date), public.resolve_hold(uuid, public.disposition, text),
  public.cancel_return(uuid, text), public.record_refund(uuid, uuid, bigint, text, date, text, uuid) to authenticated, service_role;

-- ROLLBACK (manual, only if no return exists yet): restore stock_availability from 20261219000300_purchasing.sql, drop the five functions and two helpers,
-- drop tables order_refunds, return_lines, order_returns, the three enum types and the two sequences.
