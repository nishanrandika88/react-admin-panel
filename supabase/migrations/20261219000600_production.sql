-- Increment 5: production tracking (queue -> press -> QC -> pass / rework / scrap).
-- OPT-IN: an administrator switches "production tracking" on. While it is off, nothing here runs and orders behave exactly as before.
-- When on:
--   * moving an order to In progress queues one production job per open item;
--   * an operator starts the press: the item's materials (garment, transfer, packing) are CONSUMED from stock at that moment
--     (product-based lines; before this the reservation was only consumed at dispatch);
--   * after pressing, QC decides: pass (the item becomes Done by itself), rework (press again, no new materials) or scrap
--     (the materials are wasted; a fresh attempt is queued and its materials are reserved again);
--   * items with a live job can no longer be ticked Done by hand: production is the single source of truth.
-- Orders with legacy lines and per-order inputs (courier bag etc.) still consume at dispatch, as before.
-- Who: staff and admins run production; only admins switch tracking on or off.
-- Rollback: see the bottom.

alter table public.app_settings add column production_tracking boolean not null default false;

create table public.production_jobs (
  id            uuid primary key default gen_random_uuid(),
  order_id      uuid not null references public.orders (id),
  order_item_id uuid not null references public.order_items (id),
  attempt_no    int  not null default 1 check (attempt_no between 1 and 20),
  status        text not null default 'queued' check (status in ('queued', 'pressing', 'qc', 'passed', 'rework', 'scrapped', 'cancelled')),
  operator_id   uuid references public.profiles (id),
  started_at    timestamptz,
  pressed_at    timestamptz,
  qc_at         timestamptz,
  qc_by         uuid references public.profiles (id),
  qc_note       text check (char_length(qc_note) <= 300),
  rework_count  int  not null default 0 check (rework_count >= 0),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (order_item_id, attempt_no)
);
create unique index production_jobs_live_uq on public.production_jobs (order_item_id) where status not in ('scrapped', 'cancelled');
create index production_jobs_status_idx on public.production_jobs (status, created_at);
create index production_jobs_order_idx  on public.production_jobs (order_id);

-- who did what, when: append-only
create table public.production_events (
  id            bigint generated always as identity primary key,
  job_id        uuid not null references public.production_jobs (id),
  order_id      uuid not null references public.orders (id),
  order_item_id uuid not null references public.order_items (id),
  event         text not null,
  from_status   text,
  to_status     text,
  operator_id   uuid references public.profiles (id),
  actor_id      uuid references public.profiles (id) default auth.uid(),
  note          text,
  at            timestamptz not null default now()
);
create index production_events_job_idx on public.production_events (job_id, id);

create function public.production_events_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'Production history cannot be changed or removed.' using errcode = '23514', hint = 'user'; end $$;
create trigger production_events_no_change before update or delete on public.production_events for each row execute function public.production_events_immutable();
create trigger production_jobs_updated_at before update on public.production_jobs for each row execute function public.set_updated_at();
create trigger production_jobs_audit after insert or update on public.production_jobs for each row execute function public.audit_row();

alter table public.stock_reservations add column production_job_id uuid references public.production_jobs (id);   -- the attempt that consumed it

-- ================================================================ helpers
create function public._prod_on() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select production_tracking from public.app_settings limit 1), false)
$$;

create function public._prod_event(p_job public.production_jobs, p_event text, p_from text, p_to text, p_note text) returns void
language sql security definer set search_path = '' as $$
  insert into public.production_events (job_id, order_id, order_item_id, event, from_status, to_status, operator_id, note)
  values (p_job.id, p_job.order_id, p_job.order_item_id, p_event, p_from, p_to, p_job.operator_id, nullif(btrim(p_note), ''))
$$;

-- queue a job for every open, not-yet-done item of the order that has no live job
create function public._prod_queue(p_order uuid, p_item uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare i record; j public.production_jobs;
begin
  for i in select id from public.order_items where order_id = p_order and status = 'todo' and (p_item is null or id = p_item)
            and not exists (select 1 from public.production_jobs pj where pj.order_item_id = order_items.id and pj.status not in ('scrapped', 'cancelled')) loop
    insert into public.production_jobs (order_id, order_item_id, attempt_no)
    values (p_order, i.id, coalesce((select max(attempt_no) from public.production_jobs where order_item_id = i.id), 0) + 1) returning * into j;
    perform public._prod_event(j, 'queued', null, 'queued', null);
  end loop;
end $$;

create function public.production_on_order() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public._prod_on() then perform public._prod_queue(new.id); end if;
  return null;
end $$;
create trigger orders_production_queue after update of status on public.orders
  for each row when (new.status = 'in_progress' and old.status is distinct from 'in_progress') execute function public.production_on_order();

create function public.production_on_item_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public._prod_on() and (select status from public.orders where id = new.order_id) = 'in_progress' then perform public._prod_queue(new.order_id, new.id); end if;
  return null;
end $$;
create trigger order_items_production_queue after insert on public.order_items for each row execute function public.production_on_item_insert();

create function public.production_on_item_cancel() returns trigger
language plpgsql security definer set search_path = '' as $$
declare j public.production_jobs;
begin
  for j in select * from public.production_jobs where order_item_id = new.id and status not in ('scrapped', 'cancelled', 'passed') loop
    update public.production_jobs set status = 'cancelled' where id = j.id;
    perform public._prod_event(j, 'cancelled', j.status, 'cancelled', 'Item cancelled');
  end loop;
  return null;
end $$;
create trigger order_items_production_cancel after update of status on public.order_items
  for each row when (new.status = 'cancelled' and old.status <> 'cancelled') execute function public.production_on_item_cancel();

-- production is the single source of truth for an item that has a live job
create function public.production_guard_item() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('app.production_write', true) = 'on' or new.status = old.status or new.status = 'cancelled' then return new; end if;
  if exists (select 1 from public.production_jobs where order_item_id = new.id and status not in ('scrapped', 'cancelled')) then
    raise exception 'This piece is tracked in Production. Finish it there (press, then QC) instead of changing it by hand.' using errcode = '23514', hint = 'user';
  end if;
  return new;
end $$;
create trigger order_items_production_guard before update of status on public.order_items for each row execute function public.production_guard_item();

-- do not re-reserve what production has already consumed; leave reprint reservations ('#' scopes) alone
create or replace function public.sync_order_reservations(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  update public.stock_reservations r set status = 'released'
   where r.order_id = p_order and r.status = 'reserved' and position('#' in r.scope) = 0
     and not exists (select 1 from public._desired_reservations(p_order) d where d.scope = r.scope);
  update public.stock_reservations r set quantity = d.quantity
    from public._desired_reservations(p_order) d
   where r.order_id = p_order and r.status = 'reserved' and position('#' in r.scope) = 0 and r.scope = d.scope and r.quantity <> d.quantity;
  insert into public.stock_reservations (order_id, order_item_id, recipe_line_id, kind, stock_key, scope, quantity)
  select p_order, d.order_item_id, d.recipe_line_id, d.kind, d.stock_key, d.scope, d.quantity
    from public._desired_reservations(p_order) d
   where not exists (select 1 from public.stock_reservations r where r.order_id = p_order and r.status = 'reserved' and split_part(r.scope, '#', 1) = d.scope)
     and not exists (select 1 from public.stock_reservations r where r.order_id = p_order and r.status = 'consumed' and r.production_job_id is not null and r.scope = d.scope);
end $$;

-- ================================================================ actions
create function public._prod_load(p_job uuid, p_need_in_progress boolean default true) returns public.production_jobs
language plpgsql security definer set search_path = '' as $$
declare j public.production_jobs; v_status public.order_status;
begin
  if not public.is_active_user() then raise exception 'You do not have access.' using errcode = '42501', hint = 'user'; end if;
  select * into j from public.production_jobs where id = p_job for update;
  if not found then raise exception 'That production job does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  select status into v_status from public.orders where id = j.order_id;
  if p_need_in_progress and v_status <> 'in_progress' then raise exception 'The order is % now. Production only runs while an order is In progress.', replace(v_status::text, '_', ' ') using errcode = '23514', hint = 'user'; end if;
  return j;
end $$;

-- queued or rework -> pressing. First press consumes the item's materials; a rework press does not.
create function public.start_production(p_job uuid, p_operator uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.production_jobs; v_op uuid := coalesce(p_operator, auth.uid()); v_from text;
begin
  j := public._prod_load(p_job); v_from := j.status;
  if j.status not in ('queued', 'rework') then raise exception 'This piece is % and cannot be started.', j.status using errcode = '23514', hint = 'user'; end if;
  if v_op is null or not exists (select 1 from public.profiles where id = v_op and is_active) then raise exception 'Choose who is pressing this piece.' using errcode = '23514', hint = 'user'; end if;
  if j.status = 'queued' then
    update public.stock_reservations set status = 'consumed', production_job_id = j.id
     where order_item_id = j.order_item_id and status = 'reserved' and split_part(scope, '#', 2) = case when j.attempt_no = 1 then '' else j.attempt_no::text end;
  end if;
  update public.production_jobs set status = 'pressing', operator_id = v_op, started_at = coalesce(started_at, now()) where id = j.id returning * into j;
  perform public._prod_event(j, case when v_from = 'rework' then 'restarted' else 'started' end, v_from, 'pressing', null);
end $$;

-- pressing -> qc
create function public.finish_press(p_job uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.production_jobs;
begin
  j := public._prod_load(p_job);
  if j.status <> 'pressing' then raise exception 'This piece is not being pressed.' using errcode = '23514', hint = 'user'; end if;
  update public.production_jobs set status = 'qc', pressed_at = now() where id = j.id returning * into j;
  perform public._prod_event(j, 'pressed', 'pressing', 'qc', null);
end $$;

-- qc -> passed | rework | scrapped.  rework and scrap need a note.
create function public.qc_result(p_job uuid, p_result text, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.production_jobs; n public.production_jobs; v_note text := nullif(btrim(p_note), '');
begin
  j := public._prod_load(p_job);
  if j.status <> 'qc' then raise exception 'This piece is not waiting for QC.' using errcode = '23514', hint = 'user'; end if;
  if p_result not in ('pass', 'rework', 'scrap') then raise exception 'Choose pass, rework or scrap.' using errcode = '23514', hint = 'user'; end if;
  if p_result <> 'pass' and v_note is null then raise exception 'Say what is wrong (e.g. peeling edge, misaligned, burn mark).' using errcode = '23514', hint = 'user'; end if;
  if p_result = 'pass' then
    update public.production_jobs set status = 'passed', qc_at = now(), qc_by = auth.uid(), qc_note = v_note where id = j.id returning * into j;
    perform set_config('app.production_write', 'on', true);
    update public.order_items set status = 'done' where id = j.order_item_id;
    perform set_config('app.production_write', 'off', true);
    perform public._prod_event(j, 'qc_passed', 'qc', 'passed', v_note);
  elsif p_result = 'rework' then
    update public.production_jobs set status = 'rework', qc_at = now(), qc_by = auth.uid(), qc_note = v_note, rework_count = rework_count + 1 where id = j.id returning * into j;
    perform public._prod_event(j, 'qc_rework', 'qc', 'rework', v_note);
  else
    update public.production_jobs set status = 'scrapped', qc_at = now(), qc_by = auth.uid(), qc_note = v_note where id = j.id returning * into j;
    perform public._prod_event(j, 'qc_scrapped', 'qc', 'scrapped', v_note);
    -- a replacement piece is needed: queue a new attempt and reserve its materials again (the scrapped ones are wasted)
    insert into public.production_jobs (order_id, order_item_id, attempt_no) values (j.order_id, j.order_item_id, j.attempt_no + 1) returning * into n;
    perform public._prod_event(n, 'queued', null, 'queued', 'Replacement after scrap');
    insert into public.stock_reservations (order_id, order_item_id, recipe_line_id, kind, stock_key, scope, quantity)
    select order_id, order_item_id, recipe_line_id, kind, stock_key, split_part(scope, '#', 1) || '#' || n.attempt_no, quantity
      from public.stock_reservations where production_job_id = j.id;
  end if;
end $$;

-- a piece that passed QC is found faulty before the order is Ready: send it back for rework
create function public.send_back_for_rework(p_job uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.production_jobs;
begin
  j := public._prod_load(p_job);
  if j.status <> 'passed' then raise exception 'Only a piece that passed QC can be sent back.' using errcode = '23514', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Say what is wrong.' using errcode = '23514', hint = 'user'; end if;
  update public.production_jobs set status = 'rework', rework_count = rework_count + 1, qc_note = btrim(p_note) where id = j.id returning * into j;
  perform set_config('app.production_write', 'on', true);
  update public.order_items set status = 'todo' where id = j.order_item_id;
  perform set_config('app.production_write', 'off', true);
  perform public._prod_event(j, 'sent_back', 'passed', 'rework', p_note);
end $$;

-- admin switch
create function public.set_production_tracking(p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501', hint = 'user'; end if;
  update public.app_settings set production_tracking = coalesce(p_on, false);
end $$;

-- ================================================================ RLS, grants, hardening
alter table public.production_jobs   enable row level security; alter table public.production_jobs   force row level security;
alter table public.production_events enable row level security; alter table public.production_events force row level security;
revoke all on public.production_jobs, public.production_events from anon, authenticated;
grant all on public.production_jobs, public.production_events to service_role;
grant select on public.production_jobs, public.production_events to authenticated;
create policy production_jobs_select   on public.production_jobs   for select to authenticated using (public.is_active_user());
create policy production_events_select on public.production_events for select to authenticated using (public.is_active_user());

revoke all on function public.production_events_immutable(), public._prod_on(), public._prod_event(public.production_jobs, text, text, text, text),
  public._prod_queue(uuid, uuid), public.production_on_order(), public.production_on_item_insert(), public.production_on_item_cancel(),
  public.production_guard_item(), public._prod_load(uuid, boolean) from public, anon, authenticated;
revoke all on function public.start_production(uuid, uuid), public.finish_press(uuid), public.qc_result(uuid, text, text),
  public.send_back_for_rework(uuid, text), public.set_production_tracking(boolean) from public, anon;
grant execute on function public.start_production(uuid, uuid), public.finish_press(uuid), public.qc_result(uuid, text, text),
  public.send_back_for_rework(uuid, text), public.set_production_tracking(boolean) to authenticated, service_role;

-- ROLLBACK (manual, only while production_tracking is off and no job exists): restore sync_order_reservations from 20261219000200,
-- drop the triggers and functions above, alter table stock_reservations drop column production_job_id, drop tables production_events and production_jobs,
-- alter table app_settings drop column production_tracking.
