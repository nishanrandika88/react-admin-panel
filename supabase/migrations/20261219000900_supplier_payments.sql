-- Upgrade step: what you owe each supplier. Payments are recorded against a purchase order, by an administrator only.
-- A payment is immutable (a wrong one is corrected with a reversing entry), idempotent (client key), and may be made before
-- the goods arrive (a prepayment) but never exceeds the order total. Money is integer minor units.

create sequence public.supplier_payment_number_seq;

create table public.supplier_payments (
  id          uuid primary key default gen_random_uuid(),
  display_id  text not null unique,                                        -- SP-000123
  client_key  uuid not null unique,
  purchase_id uuid not null references public.purchase_orders (id),
  paid_on     date not null,
  amount_minor bigint not null check (amount_minor <> 0 and abs(amount_minor) <= 10000000000),   -- negative = reversal of an earlier payment
  method      text not null check (method in ('cash', 'bank_transfer', 'other')),
  reference   text check (char_length(reference) <= 100),
  note        text check (char_length(note) <= 300),
  reverses_id uuid unique references public.supplier_payments (id),
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  check ((amount_minor < 0) = (reverses_id is not null))
);
create index supplier_payments_purchase_idx on public.supplier_payments (purchase_id);

create function public.supplier_payments_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin new.display_id := 'SP-' || lpad(nextval('public.supplier_payment_number_seq')::text, 6, '0'); return new; end $$;
create trigger supplier_payments_ins before insert on public.supplier_payments for each row execute function public.supplier_payments_before_insert();

create function public.supplier_payments_immutable() returns trigger
language plpgsql security definer set search_path = '' as $$
begin raise exception 'A supplier payment cannot be changed. Record a reversal instead.' using errcode = '23514', hint = 'user'; end $$;
create trigger supplier_payments_no_change before update or delete on public.supplier_payments for each row execute function public.supplier_payments_immutable();
create trigger supplier_payments_audit after insert on public.supplier_payments for each row execute function public.audit_row();

-- ================================================================ record / reverse
create function public.record_supplier_payment(p_purchase uuid, p_amount bigint, p_paid_on date, p_method text, p_reference text, p_note text, p_client_key uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare po public.purchase_orders; v_id uuid; v_paid bigint;
begin
  if not public.is_admin() then raise exception 'Only an administrator can record a supplier payment.' using errcode = '42501', hint = 'user'; end if;
  if p_client_key is null then raise exception 'Missing duplicate-protection key.' using errcode = '22023'; end if;
  select id into v_id from public.supplier_payments where client_key = p_client_key;
  if found then return v_id; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount greater than zero.' using errcode = '23514', hint = 'user'; end if;
  if p_method not in ('cash', 'bank_transfer', 'other') then raise exception 'Choose how it was paid.' using errcode = '23514', hint = 'user'; end if;
  select * into po from public.purchase_orders where id = p_purchase for update;
  if not found then raise exception 'That purchase order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if po.status in ('draft', 'cancelled') then raise exception 'Place the order first: a draft or cancelled order cannot be paid.' using errcode = '23514', hint = 'user'; end if;
  select coalesce(sum(amount_minor), 0) into v_paid from public.supplier_payments where purchase_id = p_purchase;
  if v_paid + p_amount > po.total_minor then
    raise exception 'That is more than is left to pay on % (the order total is %, already paid %).', po.display_id, po.total_minor, v_paid using errcode = '23514', hint = 'user';
  end if;
  insert into public.supplier_payments (client_key, purchase_id, paid_on, amount_minor, method, reference, note)
  values (p_client_key, p_purchase, coalesce(p_paid_on, current_date), p_amount, p_method, nullif(btrim(coalesce(p_reference, '')), ''), nullif(btrim(coalesce(p_note, '')), ''))
  returning id into v_id;
  return v_id;
end $$;

create function public.reverse_supplier_payment(p_payment uuid, p_reason text, p_client_key uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.supplier_payments; v_id uuid;
begin
  if not public.is_admin() then raise exception 'Only an administrator can reverse a supplier payment.' using errcode = '42501', hint = 'user'; end if;
  if p_client_key is null then raise exception 'Missing duplicate-protection key.' using errcode = '22023'; end if;
  select id into v_id from public.supplier_payments where client_key = p_client_key;
  if found then return v_id; end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter a reason for the reversal.' using errcode = '23514', hint = 'user'; end if;
  select * into s from public.supplier_payments where id = p_payment for update;
  if not found then raise exception 'That payment does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if s.amount_minor < 0 then raise exception 'A reversal cannot be reversed.' using errcode = '23514', hint = 'user'; end if;
  if exists (select 1 from public.supplier_payments where reverses_id = p_payment) then raise exception 'This payment was already reversed.' using errcode = '23514', hint = 'user'; end if;
  insert into public.supplier_payments (client_key, purchase_id, paid_on, amount_minor, method, reference, note, reverses_id)
  values (p_client_key, s.purchase_id, current_date, -s.amount_minor, s.method, s.display_id, btrim(p_reason), p_payment) returning id into v_id;
  return v_id;
end $$;

-- A purchase order with money paid cannot be cancelled (that would hide a refund you are owed).
create or replace function public.cancel_purchase_order(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.purchase_orders;
begin
  if not public.is_admin() then raise exception 'Only an administrator can cancel a purchase order.' using errcode = '42501', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter a reason for cancelling.' using errcode = '23514', hint = 'user'; end if;
  select * into r from public.purchase_orders where id = p_id for update;
  if not found then raise exception 'That purchase order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status not in ('draft', 'ordered') then
    raise exception '%', case when r.status = 'cancelled' then 'This purchase order is already cancelled.'
      else 'Goods have already been received on this purchase order. Close it short instead, or correct stock with an adjustment.' end using errcode = '23514', hint = 'user';
  end if;
  if (select coalesce(sum(amount_minor), 0) from public.supplier_payments where purchase_id = p_id) <> 0 then
    raise exception 'Money has been paid on this order. Reverse the payment first.' using errcode = '23514', hint = 'user';
  end if;
  update public.purchase_orders set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p_id;
end $$;

-- ================================================================ what is owed
-- received_value = goods actually received at their order cost; paid = payments less reversals.
-- owed = received_value - paid when positive; prepaid = paid - received_value when positive (money with the supplier for goods not yet received).
create view public.purchase_balances with (security_invoker = true) as
select po.id as purchase_id, po.display_id, po.supplier_id, po.status, po.total_minor,
       coalesce(l.received_value, 0)::bigint as received_value_minor,
       coalesce(p.paid, 0)::bigint as paid_minor,
       greatest(coalesce(l.received_value, 0) - coalesce(p.paid, 0), 0)::bigint as owed_minor,
       greatest(coalesce(p.paid, 0) - coalesce(l.received_value, 0), 0)::bigint as prepaid_minor
from public.purchase_orders po
left join lateral (select sum(received_qty::bigint * unit_cost_minor) as received_value from public.purchase_lines where purchase_id = po.id) l on true
left join lateral (select sum(amount_minor) as paid from public.supplier_payments where purchase_id = po.id) p on true
where po.status <> 'draft' and public.is_admin();   -- admin only: staff would otherwise see payments as zero

-- ================================================================ RLS, grants, hardening
alter table public.supplier_payments enable row level security; alter table public.supplier_payments force row level security;
revoke all on public.supplier_payments, public.purchase_balances from anon, authenticated;
grant all on public.supplier_payments, public.purchase_balances to service_role;
grant select on public.supplier_payments, public.purchase_balances to authenticated;
create policy supplier_payments_select on public.supplier_payments for select to authenticated using (public.is_admin());   -- money owed is admin-only

revoke all on function public.supplier_payments_before_insert(), public.supplier_payments_immutable() from public, anon, authenticated;
revoke all on function public.record_supplier_payment(uuid, bigint, date, text, text, text, uuid), public.reverse_supplier_payment(uuid, text, uuid) from public, anon;
grant execute on function public.record_supplier_payment(uuid, bigint, date, text, text, text, uuid), public.reverse_supplier_payment(uuid, text, uuid) to authenticated, service_role;

-- ROLLBACK (only if no payment was recorded): restore cancel_purchase_order from 20261219000300, drop the view, both functions,
-- table supplier_payments (and its triggers/functions) and sequence supplier_payment_number_seq.
