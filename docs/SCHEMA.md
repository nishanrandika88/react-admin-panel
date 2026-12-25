# SCHEMA — proposed relational design

Status: **partly implemented** (Phases 1, 2 and 4 are applied; vendors, purchases, inventory and stock ledger are still proposals). Companion: [PLAN.md](PLAN.md).
Conventions: Postgres 15 (Supabase). `id uuid pk default gen_random_uuid()` unless noted. Money = `bigint` minor units (`*_minor`), `CHECK >= 0`. Times = `timestamptz`. Names are snake_case. Every table: `created_at`, `updated_at` (trigger), and `created_by uuid → profiles.id` where a person creates rows. All FKs `ON DELETE RESTRICT` (nothing is ever deleted; see "Delete behavior"). RLS enabled and forced on every table. All sample values are placeholders.

## Enums

`app_role`: admin, staff
`order_status`: new, in_progress, ready, dispatched, completed, cancelled
`item_status`: pending, done, cancelled
`payment_type`: paid, cod
`collection_status`: not_required, pending, collected, remitted, failed
`inventory_kind`: blank_tshirt, dtf_sticker
`purchase_status`: draft, ordered, received, cancelled
`movement_type`: receipt, reserve, release, deduct, undo_deduct, adjustment

## Tables

### app_settings (single row)
`id boolean pk default true check (id)`, `business_name text`, `currency_code char(3) default 'LKR'`, `currency_minor_digits smallint default 2 check 0..4`, `timezone text default 'Asia/Colombo'`, `updated_by`.
Typed single-row table instead of key/value, so settings are validated by the DB. Admin-write.

### profiles
`id uuid pk references auth.users(id)`, `username citext unique not null check (username ~ '^[a-z0-9._-]{3,32}$')`, `display_name text not null`, `role app_role not null default 'staff'`, `is_active boolean not null default true`.
No email/password columns: email lives only in `auth.users`. Created by Edge Function with the Auth user. Index: unique on `username` (implicit).

### customers
`name text not null`, `phone text`, `email text`, `address text`, `notes text`, `archived_at`.
Index: `(lower(name))`, `(phone)` (not unique; family members share phones).
Needed so repeat buyers aren't retyped. Orders snapshot the delivery address, so editing a customer never rewrites history.

### Catalog and size charts (implemented, Phase 2: `20261212000400_catalog.sql`)
Replaces the earlier proposal where `size_charts.style_id` tied a chart to one style. Order-form options must not be hard-coded to size-chart categories, so a style and a chart are independent and the admin links them.

- `product_types` (name, archived_at). Seeded: T-shirt.
- `product_styles` (type_id, name, description, sort_order, archived_at): the order-form options. Seeded with the five names supplied by the owner: Raglan, Oversize Plain, Oversize Printed, Regular Fit, Crop Top. Unique `(type_id, lower(name))`.
- `colors` (name, hex?, archived_at); `style_colors` (style_id, color_id, is_available): which colours each style is sold in.
- `size_charts` (type_id, name, `audience` adult|kids, unit cm|in, notes, archived_at). Seeded: "Adult" and "Kids".
- `size_chart_sizes` (chart_id, size_label, size_rank, is_available): the sizes a chart can offer. Seeded: Adult XS, S, M, L, XL, 2XL, 3XL. **Kids has no sizes seeded** (admin defines them). Unavailable sizes are flagged, never deleted.
- `size_chart_points` (chart_id, name, point_rank, archived_at): measurement names. Seeded labels only: Chest width, Body length, Sleeve length.
- `size_chart_measurements` (chart_id, size_id, point_id, `value numeric(6,1)` nullable, `is_placeholder`): `CHECK (value is not null or is_placeholder)`; composite FKs force size and point to belong to the same chart. **All seeded rows have `value = null, is_placeholder = true`; no measurement is invented.**
- `style_size_charts` (style_id, type_id, audience, chart_id): `UNIQUE (style_id, audience)`; composite FKs ensure the chart has that audience and the same product type as the style. **Nothing is linked by default.**
- `offered_sizes(style_id, audience)` (SECURITY INVOKER): the sizes an order may use = available sizes of the linked chart, empty if the style or chart is archived or nothing is linked. The TypeScript twin is `src/catalog/sizes.ts` (`offeredSizes`); both are tested.
- RLS: active staff SELECT; admin INSERT/UPDATE; no DELETE grant or policy for anyone; all changes audited.

### vendors
`name text not null`, `contact_name`, `phone`, `email`, `address`, `notes`, `archived_at`. `UNIQUE (lower(name))`. Admin-only.

### inventory_items
`kind inventory_kind not null`, `sku text not null unique`, `name text not null`,
blank fields: `style_id → product_styles`, `color text`, `size_label text`;
sticker fields: `design_code text`, `design_name text`;
`vendor_id → vendors` (usual supplier, nullable), `reorder_level int not null default 0 check >= 0`, `archived_at`.
Checks: `kind='blank_tshirt'` ⇒ style_id, color, size_label not null and design fields null; `kind='dtf_sticker'` ⇒ design_code not null and blank fields null.
Uniques (partial): `(style_id, lower(color), size_label) where kind='blank_tshirt'`; `(lower(design_code)) where kind='dtf_sticker'`.
One table for both kinds because both are bought, counted and consumed identically. **No cost column here** so Staff can read it.
Stock quantities are not stored here (see ledger).

### purchases
`display_id text unique not null` (`PUR-000045`, from `purchase_number_seq`, immutable), `vendor_id → vendors`, `status purchase_status default 'draft'`, `ordered_at date`, `currency_code char(3) not null` (snapshot), `total_minor bigint` (derived = Σ line totals), `notes`.
Index: `(vendor_id)`, `(status, created_at desc)`. Admin-only.

### purchase_items
`purchase_id → purchases`, `inventory_item_id → inventory_items`, `quantity int not null check > 0`, `received_quantity int not null default 0 check (received_quantity between 0 and quantity)`, `unit_cost_minor bigint not null check >= 0`.
`UNIQUE (purchase_id, inventory_item_id)`. Index: `inventory_item_id`. Admin-only (costs).

### orders
`display_id text unique not null` (`ORD-000123`, from `order_number_seq`, immutable),
`customer_id → customers not null`, `status order_status not null default 'new'`,
snapshot delivery: `ship_name text not null`, `ship_phone text not null`, `ship_address text not null`,
`payment_type payment_type not null`, `collection_status collection_status not null`,
`currency_code char(3) not null` (snapshot from app_settings),
`courier_charge_minor bigint not null default 0 check >= 0`,
**derived:** `items_total_minor bigint not null default 0`, `order_total_minor bigint not null default 0`,
`courier_name text`, `tracking_no text`, `dispatched_at timestamptz`, `completed_at timestamptz`, `cancelled_at timestamptz`, `cancel_reason text`, `notes`.
Checks:
- `payment_type='paid'` ⇒ `collection_status='not_required'`
- `order_total_minor = items_total_minor + courier_charge_minor`
- `status='completed'` ⇔ `completed_at is not null`; `status='cancelled'` ⇔ `cancelled_at is not null` and `cancel_reason is not null`
Indexes: `(status, created_at desc)`, `(customer_id)`, `(collection_status) where payment_type='cod' and collection_status in ('pending','collected')`, `(created_at desc)`. Search by `display_id` uses the unique index.

### order_items
`order_id → orders`, `line_no int not null check > 0`, `blank_item_id → inventory_items not null`, `sticker_item_id → inventory_items` (nullable), `price_minor bigint not null check >= 0`, `placement_note text`, `status item_status not null default 'pending'`, `done_at`, `done_by → profiles`, `cancelled_at`.
`UNIQUE (order_id, line_no)`. Checks: `status='done'` ⇔ `done_at is not null`; trigger verifies `blank_item_id` is kind `blank_tshirt` and `sticker_item_id` is `dtf_sticker`.
Indexes: `(order_id)`, `(blank_item_id)`, `(sticker_item_id)`, `(status) where status='pending'`.
No quantity column: one row = one garment (open question Q3 in PLAN.md).

### stock_movements (append-only ledger)
`inventory_item_id → inventory_items`, `movement_type`, `on_hand_delta int not null default 0`, `reserved_delta int not null default 0`, `order_item_id → order_items` (nullable), `purchase_item_id → purchase_items` (nullable), `reason text` (required when `movement_type='adjustment'`), `created_by`, `created_at`.
Checks: at least one delta non-zero; type/delta sign consistent (e.g. `receipt` ⇒ on_hand_delta > 0, reserved_delta = 0; `deduct` ⇒ both < 0).
Indexes: `(inventory_item_id, created_at)`, `(order_item_id)`, `(purchase_item_id)`.
No UPDATE/DELETE (trigger raises; no policy). Inserted only by SECURITY DEFINER functions.

### audit_log (append-only)
`id bigint identity pk`, `at timestamptz default now()`, `actor_id uuid` (auth.uid(), or the acting admin passed to an admin RPC; null for system/dashboard), `table_name text`, `row_id text` (text because `app_settings.id` is boolean), `action text check in ('insert','update','archive','cancel','transition')`, `old_data jsonb`, `new_data jsonb`.
Written by one generic AFTER trigger on business tables. Stores only changed columns, with a per-table **denylist** (never anything credential-like; profiles has none to leak, and Edge Function request bodies are never logged). Indexes: `(table_name, row_id, at)`, `(actor_id, at)`. Admin-read only; no client write policy.

### Reference data and price tables (implemented, `20261212000600_reference_data.sql`, `…700_pricing_data.sql`)
All: staff SELECT, admin INSERT/UPDATE, no DELETE, `archived_at` = deactivated, audit trigger, `updated_at`. Detail and rationale in DECISIONS.md (Part 2).
`categories`, `products`, `product_variants` (the brief's "product type"; `product_id`), `gsm_options` (`label`), `materials`, `fabrics`, `fabric_compositions` (fabric, material, percent; write only via `save_fabric_composition()`; live lines must total 100), `importers`, `suppliers` (`supplies_products/prints/packing`), `sizes` (product + product type), `measurement_types`, `measurements` (inches `numeric(7,4)`, per size + type), `print_types` (`is_none`), `print_sizes` (per type; none for "no print"), `print_locations` (per print size), `courier_partners`, `courier_lanes`, `courier_categories`, `courier_rates` (partner + lane + category; first/additional kg minor units, nullable), `packing_items` (supplier, unit price nullable, `stock_qty`), `tshirt_prices` (product type + colour + GSM + fabric + size), `print_prices` (print type + print size), `app_settings.margin_percent` (default 30). `colors` is shared with the legacy catalog. Legacy `product_types`/`product_styles`/size-chart tables are unchanged and still drive the order form.

### Orders (implemented, Phase 4: `20261212000500_orders.sql`) — supersedes the `orders` / `order_items` proposal above
What was built differs from the proposal because the owner's field list is simpler: no `customers` table (name, address and contact number are fields of the order), no inventory link yet (an item names a style, colour and size from the catalog), no `collection_status` enum.

- `orders`: `display_id` (`ORD-000123`, sequence + trigger, immutable), `ordered_date` (set once, immutable, not in the future), `customer_name`, `address`, `contact_number` (CHECK: optional `+`, 7–15 digits), `courier_charge_minor`, `payment_type` (`paid`/`cod`), `tracking_number` (UI label "Courier tracking / consignment no."), `note`, `status` (`new`→`in_progress`→`ready`→`dispatched`→`completed`, or `cancelled`), `cod_collected_at`, `completed_at`/`cancelled_at` (trigger-set), `cancel_reason`, `currency_code` + `currency_minor_digits` (snapshot), `items_total_minor`, `order_total_minor` (derived).
- `order_items`: `line_no` (per order, never reused), `style_id`, `audience`, `color_id`, `size_label`, `price_minor`, `design_option`, `design_id`, `design_source` (`custom`/`in_store`), `status` (`todo`/`done`/`cancelled`), `done_at`, `cancelled_at`.
- Checks and triggers: totals (`order_total = items_total + courier`), status transition table (`order_transition_allowed()`), Ready needs every active item Done, Dispatched needs a tracking number, COD completion needs `cod_collected_at`, cancel needs a reason and cascades to items, items editable only in New/In progress, last open item cannot be cancelled alone, size/colour re-checked against the catalog whenever style/group/size/colour change, completed and cancelled orders read-only.
- RLS: active staff and admin SELECT/INSERT/UPDATE; **no DELETE** for anyone; column-level grants keep id, display_id, totals, `completed_at`, `cancelled_at` and currency out of client reach.
- `save_order(order_id|null, order, items, expected_updated_at)` (SECURITY INVOKER): atomic create/edit; items with `cancel: true` are cancelled, never deleted; a stale `expected_updated_at` is rejected.
- `audit_row()` now labels status changes `transition` and cancellations `cancel`.

### Order pricing (Part 3: `20261212000800_order_pricing.sql`) — amends the Orders section above
- `orders` adds: `pricing_mode` (`legacy` for rows that existed before; `catalog` for all new), `margin_percent` (snapshot of `app_settings.margin_percent` at creation), `margin_minor`, `courier_partner_id/lane_id/category_id`, `weight_kg numeric(7,3)`, `courier_override_minor` + `courier_reason`, `courier_source` (`rate`/`override`), `courier_first_kg_minor`, `courier_additional_kg_minor`, `courier_extra_kg` (rate snapshot). Total rule is now `order_total = items_total + margin + courier_charge`. `courier_charge_minor` is computed, not client-writable.
- `order_items`: legacy `style_id/audience/size_label` are nullable (legacy items only); new `category_id`, `product_id`, `variant_id`, `size_id`, `gsm_id`, `fabric_id`, `importer_id`, `print_type_id`, `print_size_id`, `print_location_id`, `packing` (jsonb: input `[{packing_item_id, quantity}]`, stored as `[{packing_item_id, name, quantity, unit_price_minor}]`), price snapshots `tshirt_price_minor`, `print_price_minor`, `packaging_price_minor`, manual inputs `tshirt_manual_minor`, `print_manual_minor`, `packaging_manual_minor` + `manual_reason`. `price_minor` = item subtotal and is trigger-set. Composite FKs keep size within product type and print size within print type; `order_items_shape` allows either the legacy shape or the full catalog shape.
- Triggers/functions: `order_items_pricing()` (ownership + active checks, price lookup, manual rules, packing snapshot; reprices only when a price input changes), `orders_price()` (courier lookup/override, margin half-up, total), replaced `orders_before_insert/update`, `order_items_check_catalog` (skips catalog items), `order_items_before_update` (locks content on Ready/Dispatched).
- `save_order(order_id|null, order jsonb, items jsonb, expected_updated_at)` takes selections, not prices. Legacy orders accept details only and `items = []`.

### Inventory and extra packing (Part 4: `20261212000900_inventory.sql`)
- `stock_movements` (append-only ledger; INSERT only; staff may insert receipts, admins adjustments): `kind` (`blank`/`print`/`packing`), `movement_type` (`receipt`/`adjustment`), `moved_on`, `quantity` (receipt > 0; adjustment signed, reason required), `supplier_id`, `unit_cost_minor`, `reason`, `note`; key columns by kind (blank: `product_id, variant_id, color_id, gsm_id, fabric_id, size_id`; print: `print_type_id, print_size_id`; packing: `packing_item_id`) enforced by `stock_shape` and composite FKs; `stock_key` generated text (`stock_key()`); `created_by` set by trigger. Audited.
- `stock_alerts(stock_key pk, min_qty)`: low-stock threshold per stock line (admin).
- View `stock_levels` (security invoker): per `stock_key`, `received`, `adjusted`, `used` (non-cancelled order items and order extras), `on_hand`.
- `orders` adds `extra_packing` (jsonb: input `[{packing_item_id, quantity}]`, stored as `[{packing_item_id, name, quantity, unit_price_minor}]`), `extra_packing_minor`, `extra_packing_manual_minor` + `extra_packing_reason`. Total rule: `order_total = items_total + extra_packing + margin + courier_charge`; margin = % of items only (Part 5). `packing_items.per_order` / `add_by_default` (Part 5, `20261212001000_packing_scope.sql`): per-order packing is allowed only in `orders.extra_packing`, per-item packing only in `order_items.packing`, checked by triggers (already-saved lines are grandfathered). `save_order` takes `extra_packing` in the order payload.
- `packing_items.stock_qty` removed (opening counts moved to adjustments); `unit_price_minor` is the price charged.

### Settings and branding (Part 6: `20261212001100_settings_branding.sql`)
- `app_settings` adds `logo_path` (null or `logo/<name>`; format checked) and `date_format` (`dmy`/`mdy`/`ymd`, default `dmy`); both are in the admin-only column grant. Audited like every other setting.
- Storage bucket `branding`: public, 512 KB, `image/png|jpeg|webp` only. Policies on `storage.objects`: authenticated SELECT; INSERT/UPDATE/DELETE only for admins.
- `public_branding()` (SECURITY DEFINER, executable by anon): returns only `business_name` and `logo_path`.
- `dashboard_counts()` (SECURITY INVOKER, authenticated): jsonb of order counts by status.

### Products and per-item pricing (`20261225000100_independent_sizes_locations.sql`, `20261225000200_product_pricing.sql`) — amends the order pricing sections above
- `sizes` and `print_locations` are shared lists (no product type / print size parent); any size goes with any type, any print size with any location.
- `app_settings` adds `margin_type` (`percent`/`amount`) and `margin_amount_minor`.
- `catalog_products`: saved end products (`product_id, variant_id, color_id, gsm_id, fabric_id, size_id, prints, packing, price_minor, margin_type, margin_value, image_path, match_key, archived_at`). `match_key` = garment + each print's size and location (artwork and packing excluded), unique while live. Staff read; admins write; `save_item_as_product()` lets staff add one from an order item. Pictures: `product-images/catalog/`.
- `component_cost()` / `component_costs()`: average purchase cost from stock receipts (blank garment, transfer per print size, packing). A missing cost is never guessed.
- `order_items` adds `unit_price_minor, margin_type, margin_value, cost_minor, catalog_product_id`. `price_minor = unit_price_minor + margin`. An empty price defaults to the product's price, else the cost. The `tshirt_/print_/packaging_` price and manual columns are no longer written for new or repriced items; `tshirt_prices` and `print_prices` are no longer used for pricing.
- New orders have `margin_percent = 0` (the margin is in each item); older orders keep their order-level margin. Extra packing is charged at average purchase cost (`20261225000300_extra_packing_cost.sql`); a typed `extra_packing_manual_minor` (including 0) replaces the total and needs no reason. `packing_items.unit_price_minor` is no longer used.

### Typed totals and order discount (`20261225000500_final_price_and_discount.sql`)

- `catalog_products.final_price_minor`, `order_items.final_price_minor` (nullable): a typed selling price, kept exactly; the margin is derived from it (percent to 2 decimals, or an amount when the cost is 0 or the percent would exceed 1000). Null = cost plus margin. A final price below cost is rejected.
- `orders.discount_type` (`amount`/`percent`), `discount_value` (minor units, or percent up to 100), `discount_minor` (trigger-set). The base is items + extra packing (+ the legacy order margin), the discount is capped at it, and the courier charge is never discounted. It cannot change after dispatch. `order_total = items_total + extra_packing + margin - discount + courier_charge`.

### Product variations (`20261225000600_product_variations.sql`) — amends `catalog_products` above

- One product is a design: `variant_id` + print sizes and places (optionally with artwork, `prints[].design_id`). It is offered in `color_ids`, `size_ids`, `gsm_ids`, `fabric_ids`; `color_id`, `size_id`, `gsm_id`, `fabric_id` are the default choice.
- `price_rows` (jsonb: `[{size_ids, gsm_ids, fabric_ids, price_minor}]`) are selling prices for any colour. Rows cannot overlap or use unticked options. A choice with no row is cost plus the product's margin (or the Settings margin). `price_minor` is only the fallback cost. `final_price_minor` and `match_key` are removed.
- `color_images` (jsonb: colour id -> path); a colour without one shows `image_path`.
- No two live products may share type, print places and artwork for an overlapping choice.
- An order item stays linked while its choice is one the product offers.

## Implemented so far (Phase 1, migrations `20261212000100_core_auth.sql`, `20261212000200_audit.sql`)

`profiles`, `app_settings`, `audit_log`; helpers `is_active_user()`, `is_admin()`, `current_app_role()` (renamed from `current_role()`, a reserved word); trigger `guard_profile_update` (id/username immutable; last active admin cannot be demoted or deactivated); service-role-only RPCs `admin_create_profile`, `admin_update_profile`, `resolve_account_email`. Clients may only `SELECT profiles` and `UPDATE profiles(display_name)` for their own row (column-level grant plus RLS). Phase 2 adds the catalog tables described above; Phase 4 adds orders. Tables not listed are still design only.

## Derived values and how they are kept correct

| Value | Mechanism |
|---|---|
| `orders.display_id`, `purchases.display_id` | BEFORE INSERT trigger from sequence; BEFORE UPDATE rejects change |
| `order_items.line_no` | BEFORE INSERT trigger: lock parent order row, `coalesce(max(line_no),0)+1` |
| `orders.items_total_minor`, `order_total_minor` | AFTER INSERT/UPDATE on order_items and BEFORE UPDATE on orders recompute; sum excludes `cancelled` items |
| `orders.completed_at / cancelled_at` | set only inside transition RPC; direct edits blocked by trigger |
| `purchases.total_minor` | recomputed from purchase_items |
| On-hand / reserved / available | view `inventory_levels` = `sum(on_hand_delta)`, `sum(reserved_delta)`, `on_hand - reserved` per item |
| `purchase_items.received_quantity`, purchase status | `receive_purchase()` only |

## Functions (SECURITY DEFINER, `set search_path = public`, check `is_active_user()` and role inside)

`create_order(...)`, `add_order_item(...)`, `update_order_item(...)`, `mark_item_done(item_id)`, `reopen_item(item_id)` (admin), `cancel_item(item_id, reason)`, `cancel_order(order_id, reason)`, `transition_order(order_id, new_status, ...)`, `receive_purchase(purchase_id, lines jsonb)` (admin), `adjust_stock(item_id, delta, reason)` (admin). Each locks the affected `inventory_items` row(s) in id order before reading levels, which prevents races and deadlocks.

## Delete behavior

- No DELETE policy for any role; `ON DELETE RESTRICT` on every FK.
- Master data (customers, vendors, product_styles, size_charts, inventory_items): `archived_at` set; archived rows are hidden from pickers but still resolve on old orders/purchases.
- Orders/items: `cancelled`, with reason and timestamp. Purchases: `cancelled`.
- Users: `is_active = false` (and Auth ban); the `profiles` row stays so `created_by`/`audit_log` stay attributable.
- Ledger and audit: immutable.

## RLS summary (full table in PLAN.md §7)

Admin: all tables. Staff: customers, orders, order_items read/write; catalog and inventory read-only; `profiles` read (own display_name update); **no** access to vendors, purchases, purchase_items, audit_log; app_settings read-only. Anonymous: nothing. Policies all begin with `is_active_user()`.

## Index list (beyond PKs, uniques, and those above)

FK indexes on every referencing column (`order_items.order_id`, `inventory_items.style_id`, `inventory_items.vendor_id`, `orders.customer_id`, etc.). Trigram search (`pg_trgm`) on customer name/phone is deferred; plain `lower()` btree is enough at this scale.
