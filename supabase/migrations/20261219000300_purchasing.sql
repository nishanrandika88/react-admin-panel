-- Upgrade step 3: purchasing. Suppliers' item codes and costs, purchase orders, goods receipts, and "inbound" stock.
--
-- The rule that matters: a purchase order does NOT change stock. Stock rises only when goods are received, through
-- receive_goods(), which writes the existing append-only ledgers (stock_movements / transfer_movements) with the
-- supplier and the cost per unit. Receiving is idempotent (a client key), cannot exceed what is still to come, and
-- cannot be edited afterwards; a mistake is corrected with a stock adjustment like any other.
--
-- What can be purchased: blank garments, ready-to-press transfers (by design and print size) and packing items.
-- Cost prices live here and on receipts; selling prices stay on the Price list and never mix with them.
-- Who: admins create, place, cancel and close purchase orders and keep supplier items; staff and admins receive goods.

create sequence public.purchase_number_seq;
create sequence public.receipt_number_seq;

-- ================================================================ supplier items (their code and your cost)
create table public.supplier_items (
  id            uuid primary key default gen_random_uuid(),
  supplier_id   uuid not null references public.suppliers (id),
  kind            text not null check (kind in ('blank', 'transfer', 'packing')),
  variant_id      uuid references public.product_variants (id),
  color_id        uuid references public.colors (id),
  gsm_id          uuid references public.gsm_options (id),
  fabric_id       uuid references public.fabrics (id),
  size_id         uuid,
  design_id       uuid references public.designs (id),
  print_size_id   uuid references public.print_sizes (id),
  packing_item_id uuid references public.packing_items (id),
  foreign key (size_id, variant_id) references public.sizes (id, variant_id),
  stock_key       text generated always as (
    case kind
      when 'blank' then public.stock_key('blank', variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null)
      when 'transfer' then 'transfer:' || design_id::text || ':' || print_size_id::text
      else public.stock_key('packing', null, null, null, null, null, null, null, packing_item_id) end) stored,
  check (
    (kind = 'blank' and variant_id is not null and color_id is not null and gsm_id is not null and fabric_id is not null and size_id is not null
       and design_id is null and print_size_id is null and packing_item_id is null)
    or (kind = 'transfer' and design_id is not null and print_size_id is not null
       and variant_id is null and color_id is null and gsm_id is null and fabric_id is null and size_id is null and packing_item_id is null)
    or (kind = 'packing' and packing_item_id is not null
       and variant_id is null and color_id is null and gsm_id is null and fabric_id is null and size_id is null and design_id is null and print_size_id is null)),
  supplier_code text check (char_length(btrim(supplier_code)) between 1 and 60),
  unit_cost_minor bigint check (unit_cost_minor between 0 and 10000000000),     -- last agreed cost per unit; blank = not known
  note          text check (char_length(note) <= 300),
  archived_at   timestamptz,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index supplier_items_live_uq on public.supplier_items (supplier_id, stock_key) where archived_at is null;
create index supplier_items_key_idx on public.supplier_items (stock_key);

-- ================================================================ purchase orders
create table public.purchase_orders (
  id            uuid primary key default gen_random_uuid(),
  display_id    text not null unique,                                   -- PO-000123
  client_key    uuid unique,                                            -- duplicate protection for a double-clicked "Save"
  supplier_id   uuid not null references public.suppliers (id),
  status        text not null default 'draft' check (status in ('draft', 'ordered', 'partly_received', 'received', 'cancelled')),
  expected_on   date,
  note          text check (char_length(note) <= 500),
  currency_code char(3) not null,
  currency_minor_digits smallint not null,
  total_minor   bigint not null default 0 check (total_minor >= 0),
  placed_at     timestamptz,
  cancelled_at  timestamptz,
  cancel_reason text check (char_length(cancel_reason) <= 300),
  closed_short  boolean not null default false,                         -- received less than ordered and the rest was written off
  closed_reason text check (char_length(closed_reason) <= 300),
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check (status <> 'cancelled' or char_length(btrim(coalesce(cancel_reason, ''))) > 0),
  check (status in ('draft', 'cancelled') or placed_at is not null),   -- a draft can be cancelled without ever being placed
  check (not closed_short or (status = 'received' and char_length(btrim(coalesce(closed_reason, ''))) > 0))
);
create index purchase_orders_status_idx on public.purchase_orders (status, created_at desc);
create index purchase_orders_supplier_idx on public.purchase_orders (supplier_id);

create table public.purchase_lines (
  id            uuid primary key default gen_random_uuid(),
  purchase_id   uuid not null references public.purchase_orders (id),
  line_no       int  not null check (line_no > 0),
  kind            text not null check (kind in ('blank', 'transfer', 'packing')),
  variant_id      uuid references public.product_variants (id),
  color_id        uuid references public.colors (id),
  gsm_id          uuid references public.gsm_options (id),
  fabric_id       uuid references public.fabrics (id),
  size_id         uuid,
  design_id       uuid references public.designs (id),
  print_size_id   uuid references public.print_sizes (id),
  packing_item_id uuid references public.packing_items (id),
  foreign key (size_id, variant_id) references public.sizes (id, variant_id),
  stock_key       text generated always as (
    case kind
      when 'blank' then public.stock_key('blank', variant_id, color_id, gsm_id, fabric_id, size_id, null, null, null)
      when 'transfer' then 'transfer:' || design_id::text || ':' || print_size_id::text
      else public.stock_key('packing', null, null, null, null, null, null, null, packing_item_id) end) stored,
  check (
    (kind = 'blank' and variant_id is not null and color_id is not null and gsm_id is not null and fabric_id is not null and size_id is not null
       and design_id is null and print_size_id is null and packing_item_id is null)
    or (kind = 'transfer' and design_id is not null and print_size_id is not null
       and variant_id is null and color_id is null and gsm_id is null and fabric_id is null and size_id is null and packing_item_id is null)
    or (kind = 'packing' and packing_item_id is not null
       and variant_id is null and color_id is null and gsm_id is null and fabric_id is null and size_id is null and design_id is null and print_size_id is null)),
  quantity      int  not null check (quantity between 1 and 1000000),
  received_qty  int  not null default 0 check (received_qty >= 0),       -- only receive_goods() changes this
  unit_cost_minor bigint not null check (unit_cost_minor between 0 and 10000000000),
  supplier_code text check (char_length(btrim(supplier_code)) between 1 and 60),   -- snapshot of the supplier's code at order time
  created_at    timestamptz not null default now(),
  unique (purchase_id, line_no),
  unique (purchase_id, stock_key),
  check (received_qty <= quantity)
);
create index purchase_lines_key_idx on public.purchase_lines (stock_key);

-- ================================================================ goods receipts (what actually arrived)
create table public.goods_receipts (
  id          uuid primary key default gen_random_uuid(),
  display_id  text not null unique,                                      -- GR-000123
  client_key  uuid not null unique,
  purchase_id uuid not null references public.purchase_orders (id),
  received_on date not null,
  note        text check (char_length(note) <= 300),
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now()
);
create index goods_receipts_purchase_idx on public.goods_receipts (purchase_id);

create table public.goods_receipt_lines (
  id               uuid primary key default gen_random_uuid(),
  receipt_id       uuid not null references public.goods_receipts (id),
  purchase_line_id uuid not null references public.purchase_lines (id),
  quantity         int  not null check (quantity between 1 and 1000000),
  unique (receipt_id, purchase_line_id)
);
create index goods_receipt_lines_line_idx on public.goods_receipt_lines (purchase_line_id);

-- Each stock movement made by a receipt points back to it (exactly one movement per receipt line).
alter table public.stock_movements    add column receipt_line_id uuid unique references public.goods_receipt_lines (id);
alter table public.transfer_movements add column receipt_line_id uuid unique references public.goods_receipt_lines (id);

-- ================================================================ triggers, RLS
create function public.purchasing_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.created_by := auth.uid();
  if tg_table_name = 'purchase_orders' then new.display_id := 'PO-' || lpad(nextval('public.purchase_number_seq')::text, 6, '0');
  elsif tg_table_name = 'goods_receipts' then new.display_id := 'GR-' || lpad(nextval('public.receipt_number_seq')::text, 6, '0'); end if;
  return new;
end $$;
create trigger purchase_orders_a_bi before insert on public.purchase_orders for each row execute function public.purchasing_before_insert();
create trigger goods_receipts_a_bi before insert on public.goods_receipts for each row execute function public.purchasing_before_insert();

-- receipts are history: no edits, ever
create function public.receipts_immutable() returns trigger
language plpgsql security definer set search_path = '' as $$
begin raise exception 'A goods receipt cannot be changed. Correct stock with an adjustment.' using errcode = '23514', hint = 'user'; end $$;
create trigger goods_receipts_no_change before update or delete on public.goods_receipts for each row execute function public.receipts_immutable();
create trigger goods_receipt_lines_no_change before update or delete on public.goods_receipt_lines for each row execute function public.receipts_immutable();

do $$
declare t text;
begin
  foreach t in array array['supplier_items', 'purchase_orders', 'purchase_lines', 'goods_receipts', 'goods_receipt_lines'] loop
    if t in ('supplier_items', 'purchase_orders') then execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', t || '_updated_at', t); end if;
    if t <> 'goods_receipt_lines' then execute format('create trigger %I after insert or update on public.%I for each row execute function public.audit_row()', t || '_audit', t); end if;
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_active_user())', t || '_select', t);
  end loop;
end $$;
-- supplier items: admins write directly (the shape and "no archived things" rules are checked by the trigger below)
grant insert (supplier_id, kind, variant_id, color_id, gsm_id, fabric_id, size_id, design_id, print_size_id, packing_item_id, supplier_code, unit_cost_minor, note) on public.supplier_items to authenticated;
grant update (supplier_code, unit_cost_minor, note, archived_at) on public.supplier_items to authenticated;
create policy supplier_items_insert on public.supplier_items for insert to authenticated with check (public.is_admin());
create policy supplier_items_update on public.supplier_items for update to authenticated using (public.is_admin()) with check (public.is_admin());
-- purchase orders, their lines and receipts have NO client write access: only the functions below change them
grant usage on sequence public.purchase_number_seq, public.receipt_number_seq to service_role;

-- every purchasable item must exist and be active when it is added (an item deactivated later keeps working on old lines)
create function public._check_purchasable(p_kind text, p_variant uuid, p_color uuid, p_gsm uuid, p_fabric uuid, p_size uuid, p_design uuid, p_print_size uuid, p_packing uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_dt uuid; v_st uuid;
begin
  if p_kind = 'blank' then
    perform public._assert_active('product_variants', p_variant, 'product type'); perform public._assert_active('colors', p_color, 'colour');
    perform public._assert_active('gsm_options', p_gsm, 'GSM'); perform public._assert_active('fabrics', p_fabric, 'fabric'); perform public._assert_active('sizes', p_size, 'size');
  elsif p_kind = 'transfer' then
    perform public._assert_active('designs', p_design, 'design'); perform public._assert_active('print_sizes', p_print_size, 'print size');
    select print_type_id into v_dt from public.designs where id = p_design; select print_type_id into v_st from public.print_sizes where id = p_print_size;
    if v_dt is not null and v_dt <> v_st then raise exception 'That print size belongs to a different print technique than this design uses.' using errcode = '23514', hint = 'user'; end if;
  elsif p_kind = 'packing' then
    perform public._assert_active('packing_items', p_packing, 'packing item');
  else raise exception 'Choose what kind of item this is.' using errcode = '23514', hint = 'user'; end if;
end $$;
revoke all on function public._check_purchasable(text, uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;

create function public.supplier_items_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public._assert_active('suppliers', new.supplier_id, 'supplier');
  perform public._check_purchasable(new.kind, new.variant_id, new.color_id, new.gsm_id, new.fabric_id, new.size_id, new.design_id, new.print_size_id, new.packing_item_id);
  new.created_by := auth.uid();
  return new;
end $$;
create trigger supplier_items_a_bi before insert on public.supplier_items for each row execute function public.supplier_items_before_insert();

-- ================================================================ purchase order functions
create function public._po_lines(p_purchase uuid, p_lines jsonb, p_supplier uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare l jsonb; n int := 0; v_qty int; v_cost bigint; v_total bigint := 0; v_code text; v_variant uuid; v_k text;
begin
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one item to the purchase order.' using errcode = '23514', hint = 'user'; end if;
  if jsonb_array_length(p_lines) > 200 then raise exception 'A purchase order can have up to 200 lines.' using errcode = '23514', hint = 'user'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    n := n + 1;
    v_qty := (l ->> 'quantity')::int; v_cost := (l ->> 'unit_cost_minor')::bigint;
    if v_qty is null or v_qty < 1 or v_qty > 1000000 then raise exception 'Line %: enter a whole quantity of 1 or more.', n using errcode = '23514', hint = 'user'; end if;
    if v_cost is null or v_cost < 0 or v_cost > 10000000000 then raise exception 'Line %: enter the cost per unit (0 or more).', n using errcode = '23514', hint = 'user'; end if;
    v_k := l ->> 'kind';
    perform public._check_purchasable(v_k, nullif(l ->> 'variant_id', '')::uuid, nullif(l ->> 'color_id', '')::uuid, nullif(l ->> 'gsm_id', '')::uuid, nullif(l ->> 'fabric_id', '')::uuid,
      nullif(l ->> 'size_id', '')::uuid, nullif(l ->> 'design_id', '')::uuid, nullif(l ->> 'print_size_id', '')::uuid, nullif(l ->> 'packing_item_id', '')::uuid);
    v_code := nullif(btrim(l ->> 'supplier_code'), '');
    begin
      insert into public.purchase_lines (purchase_id, line_no, kind, variant_id, color_id, gsm_id, fabric_id, size_id, design_id, print_size_id, packing_item_id, quantity, unit_cost_minor, supplier_code)
      values (p_purchase, n, v_k, nullif(l ->> 'variant_id', '')::uuid, nullif(l ->> 'color_id', '')::uuid, nullif(l ->> 'gsm_id', '')::uuid, nullif(l ->> 'fabric_id', '')::uuid,
              nullif(l ->> 'size_id', '')::uuid, nullif(l ->> 'design_id', '')::uuid, nullif(l ->> 'print_size_id', '')::uuid, nullif(l ->> 'packing_item_id', '')::uuid, v_qty, v_cost, v_code);
    exception when unique_violation then
      raise exception 'Line %: that item is already on this purchase order. Change its quantity instead.', n using errcode = '23514', hint = 'user';
    end;
    v_total := v_total + v_qty::bigint * v_cost;
  end loop;
  return v_total;
end $$;
revoke all on function public._po_lines(uuid, jsonb, uuid) from public, anon, authenticated;

-- Create or edit a DRAFT purchase order (admin). Editing replaces the lines. p_client_key makes a repeated create harmless.
create function public.save_purchase_order(p_id uuid, p_order jsonb, p_lines jsonb, p_client_key uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid := p_id; v_status text; v_supplier uuid; s record; v_total bigint;
begin
  if not public.is_admin() then raise exception 'Only an administrator can create or change purchase orders.' using errcode = '42501', hint = 'user'; end if;
  v_supplier := nullif(p_order ->> 'supplier_id', '')::uuid;
  if v_supplier is null then raise exception 'Choose the supplier.' using errcode = '23514', hint = 'user'; end if;
  if v_id is null then
    if p_client_key is not null then
      select id into v_id from public.purchase_orders where client_key = p_client_key;
      if found then return v_id; end if;
    end if;
    perform public._assert_active('suppliers', v_supplier, 'supplier');
    select currency_code, currency_minor_digits into s from public.app_settings;
    insert into public.purchase_orders (client_key, supplier_id, expected_on, note, currency_code, currency_minor_digits)
    values (p_client_key, v_supplier, nullif(p_order ->> 'expected_on', '')::date, nullif(btrim(p_order ->> 'note'), ''), s.currency_code, s.currency_minor_digits)
    returning id into v_id;
  else
    select status into v_status from public.purchase_orders where id = v_id for update;
    if not found then raise exception 'That purchase order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
    if v_status <> 'draft' then raise exception 'Only a draft purchase order can be edited. Once it is placed, receive it or cancel it.' using errcode = '23514', hint = 'user'; end if;
    if v_supplier <> (select supplier_id from public.purchase_orders where id = v_id) then perform public._assert_active('suppliers', v_supplier, 'supplier'); end if;
    update public.purchase_orders set supplier_id = v_supplier, expected_on = nullif(p_order ->> 'expected_on', '')::date, note = nullif(btrim(p_order ->> 'note'), '') where id = v_id;
    delete from public.purchase_lines where purchase_id = v_id;
  end if;
  v_total := public._po_lines(v_id, p_lines, v_supplier);
  update public.purchase_orders set total_minor = v_total where id = v_id;
  return v_id;
end $$;

-- Place a draft with the supplier. Nothing about stock changes; the quantities now show as inbound.
create function public.place_purchase_order(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.purchase_orders;
begin
  if not public.is_admin() then raise exception 'Only an administrator can place a purchase order.' using errcode = '42501', hint = 'user'; end if;
  select * into r from public.purchase_orders where id = p_id for update;
  if not found then raise exception 'That purchase order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'draft' then raise exception 'This purchase order is already %.', replace(r.status, '_', ' ') using errcode = '23514', hint = 'user'; end if;
  if not exists (select 1 from public.purchase_lines where purchase_id = p_id) then raise exception 'Add at least one item before placing the order.' using errcode = '23514', hint = 'user'; end if;
  perform public._assert_active('suppliers', r.supplier_id, 'supplier');
  update public.purchase_orders set status = 'ordered', placed_at = now() where id = p_id;
end $$;

-- Cancel a purchase order that has received nothing.
create function public.cancel_purchase_order(p_id uuid, p_reason text) returns void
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
  update public.purchase_orders set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p_id;
end $$;

-- Stop waiting for the rest of a part-delivered order (the supplier will not send it).
create function public.close_purchase_order(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.purchase_orders;
begin
  if not public.is_admin() then raise exception 'Only an administrator can close a purchase order.' using errcode = '42501', hint = 'user'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Enter a reason, for example "supplier out of stock".' using errcode = '23514', hint = 'user'; end if;
  select * into r from public.purchase_orders where id = p_id for update;
  if not found then raise exception 'That purchase order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'partly_received' then raise exception 'Only a part-delivered purchase order can be closed short.' using errcode = '23514', hint = 'user'; end if;
  update public.purchase_orders set status = 'received', closed_short = true, closed_reason = btrim(p_reason) where id = p_id;
end $$;

-- ================================================================ receiving (the only thing that adds stock from a purchase)
-- p_lines: [{purchase_line_id, quantity}]. Staff and admins. Repeating the same p_client_key returns the first receipt
-- and changes nothing. Each line writes one ledger movement with the supplier and the cost per unit.
create function public.receive_goods(p_purchase uuid, p_lines jsonb, p_received_on date, p_note text, p_client_key uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare po public.purchase_orders; v_receipt uuid; l jsonb; pl public.purchase_lines; v_qty int; v_rl uuid; v_n int := 0; v_open int; v_product uuid;
begin
  if auth.uid() is null or not public.is_active_user() then raise exception 'Not allowed.' using errcode = '42501', hint = 'user'; end if;
  if p_client_key is null then raise exception 'Missing receipt key.' using errcode = '22023'; end if;
  select id into v_receipt from public.goods_receipts where client_key = p_client_key;
  if found then return v_receipt; end if;
  select * into po from public.purchase_orders where id = p_purchase for update;
  if not found then raise exception 'That purchase order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if po.status not in ('ordered', 'partly_received') then
    raise exception '%', case po.status when 'draft' then 'This purchase order has not been placed yet.' when 'cancelled' then 'This purchase order was cancelled.' else 'This purchase order is already fully received.' end using errcode = '23514', hint = 'user';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Enter the quantity received for at least one line.' using errcode = '23514', hint = 'user'; end if;
  insert into public.goods_receipts (client_key, purchase_id, received_on, note)
  values (p_client_key, p_purchase, coalesce(p_received_on, current_date), nullif(btrim(p_note), '')) returning id into v_receipt;
  for l in select * from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1;
    v_qty := (l ->> 'quantity')::int;
    if v_qty is null or v_qty < 1 or v_qty > 1000000 then raise exception 'Receipt line %: enter a whole quantity of 1 or more.', v_n using errcode = '23514', hint = 'user'; end if;
    select * into pl from public.purchase_lines where id = (l ->> 'purchase_line_id')::uuid and purchase_id = p_purchase for update;
    if not found then raise exception 'Receipt line %: that item is not on this purchase order.', v_n using errcode = '23514', hint = 'user'; end if;
    v_open := pl.quantity - pl.received_qty;
    if v_qty > v_open then raise exception 'Only % more of line % (%) is still to come. Receive that many, or add the extra with a stock adjustment.', v_open, pl.line_no, pl.stock_key using errcode = '23514', hint = 'user'; end if;
    insert into public.goods_receipt_lines (receipt_id, purchase_line_id, quantity) values (v_receipt, pl.id, v_qty) returning id into v_rl;
    update public.purchase_lines set received_qty = received_qty + v_qty where id = pl.id;
    if pl.kind = 'blank' then
      select product_id into v_product from public.product_variants where id = pl.variant_id;
      insert into public.stock_movements (kind, movement_type, moved_on, quantity, supplier_id, unit_cost_minor, note, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, receipt_line_id)
      values ('blank', 'receipt', coalesce(p_received_on, current_date), v_qty, po.supplier_id, pl.unit_cost_minor, po.display_id, v_product, pl.variant_id, pl.color_id, pl.gsm_id, pl.fabric_id, pl.size_id, v_rl);
    elsif pl.kind = 'packing' then
      insert into public.stock_movements (kind, movement_type, moved_on, quantity, supplier_id, unit_cost_minor, note, packing_item_id, receipt_line_id)
      values ('packing', 'receipt', coalesce(p_received_on, current_date), v_qty, po.supplier_id, pl.unit_cost_minor, po.display_id, pl.packing_item_id, v_rl);
    else
      insert into public.transfer_movements (design_id, print_size_id, movement_type, moved_on, quantity, supplier_id, unit_cost_minor, note, receipt_line_id)
      values (pl.design_id, pl.print_size_id, 'receipt', coalesce(p_received_on, current_date), v_qty, po.supplier_id, pl.unit_cost_minor, po.display_id, v_rl);
    end if;
  end loop;
  perform set_config('app.actor_id', auth.uid()::text, true);
  update public.purchase_orders set status = case when exists (select 1 from public.purchase_lines where purchase_id = p_purchase and received_qty < quantity) then 'partly_received' else 'received' end
   where id = p_purchase;
  return v_receipt;
end $$;

-- ================================================================ inbound in the availability view
-- Inbound = ordered but not yet received, on placed purchase orders that are still open.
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
)
select k.stock_key, coalesce(b.kind, r.kind, i.kind) as kind,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0))::bigint as on_hand,
       coalesce(r.reserved, 0)::bigint as reserved,
       (coalesce(b.on_hand, 0) - coalesce(r.consumed, 0) - coalesce(r.reserved, 0))::bigint as available,
       coalesce(i.inbound, 0)::bigint as inbound, 0::bigint as on_hold
  from (select stock_key from base union select stock_key from res union select stock_key from inb) k
  left join base b on b.stock_key = k.stock_key left join res r on r.stock_key = k.stock_key left join inb i on i.stock_key = k.stock_key;

-- ================================================================ hardening (same rules as 20261212001200)
do $$
declare f text;
begin
  foreach f in array array['public.purchasing_before_insert()', 'public.receipts_immutable()', 'public.supplier_items_before_insert()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  revoke all on function public.save_purchase_order(uuid, jsonb, jsonb, uuid), public.place_purchase_order(uuid), public.cancel_purchase_order(uuid, text),
    public.close_purchase_order(uuid, text), public.receive_goods(uuid, jsonb, date, text, uuid) from public, anon;
  grant execute on function public.save_purchase_order(uuid, jsonb, jsonb, uuid), public.place_purchase_order(uuid), public.cancel_purchase_order(uuid, text),
    public.close_purchase_order(uuid, text), public.receive_goods(uuid, jsonb, date, text, uuid) to authenticated, service_role;
end $$;

-- ROLLBACK (manual, only if no purchase order exists yet): restore stock_availability from 20261219000200_recipes_reservations.sql;
-- alter table stock_movements / transfer_movements drop column receipt_line_id; drop tables goods_receipt_lines, goods_receipts,
-- purchase_lines, purchase_orders, supplier_items; drop the functions and sequences created above.
