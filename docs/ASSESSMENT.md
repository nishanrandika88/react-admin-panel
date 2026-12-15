# ASSESSMENT — repo state vs the new reference-data and pricing brief

Date: 2026-12-12. Part 1 only: nothing in this file has been implemented. Written after inspecting the repo at commit `f9fa98b` (working tree clean) and the local Supabase database.

## 1. What exists

**Stack:** Vite 8 + React 19 + TypeScript (strict), React Router 7, TanStack Query, react-hook-form + zod, Supabase (Postgres 17, Auth, RLS), Vercel config. Tests: Vitest (jsdom UI tests, plus PGlite for DB/RLS tests in `db-tests/`) and three real-stack scripts in `integration/`. Storage is not used.

**Folders:** `src/{auth,catalog,orders,components,lib,pages,styles,test}`, `supabase/{migrations,functions}`, `db-tests/`, `integration/`, `docs/`.

**Migrations (5, in order):** `…100_core_auth`, `…200_audit`, `…300_verified_recovery_email`, `…400_catalog`, `…500_orders`.

**Tables (13, all RLS-enabled and forced):** `profiles`, `app_settings`, `audit_log`, `product_types`, `product_styles`, `colors`, `style_colors`, `size_charts`, `size_chart_sizes`, `size_chart_points`, `size_chart_measurements`, `style_size_charts`, `orders`, `order_items`. Function `offered_sizes(style, audience)`; RPC `save_order`.

**Modules:**

| Module | State |
|---|---|
| Auth, roles (admin/staff), login by username, invite, reset | Built and verified on the real local stack (Edge Functions only via the Node gateway; Deno runtime unverified) |
| Users admin | Built |
| Catalog + size charts | Built (Phase 2), admin-editable, staff read-only |
| Orders | Built (Phase 4): list/search/filter, new/edit, detail, status rules, cancel, audit |
| Stock / inventory / purchases / suppliers | **Not built** (placeholder "Coming soon" route) |
| Dashboard | **Not built** (placeholder) |
| Settings screen | **Not built.** `app_settings` exists (business name, currency, minor digits, time zone) but there is no UI and no margin column |

**Local data right now** (all from my e2e test runs, none real): 3 orders, 6 items, 8 profiles, 3 colours (White, Black, plus a "Sample …" row from the catalog e2e script). The hosted project has had no migration pushed as far as I know; **please confirm** (see Questions).

## 2. Overlap with the new brief

### 2a. A naming collision you need to decide on
The brief and the existing code use the same words for different levels.

| Brief | Existing table | Existing seed |
|---|---|---|
| **product** (t-shirt, collar t-shirt/polo, shorts, denim, frocks) | `product_types` | T-shirt |
| **product type** (oversize, regular, raglan) | `product_styles` (FK `type_id` → `product_types`) | Raglan, Oversize Plain, Oversize Printed, Regular Fit, Crop Top |

The structure matches one-to-one; only the names differ. The brief also needs a **new** table called `product_types`, which is already taken.

### 2b. Per-entity assessment

| Brief entity | Existing | Verdict |
|---|---|---|
| categories (unisex, men, women) | none; `order_items.audience` and `size_charts.audience` are adult/kids | **Missing.** Adult/kids is a different idea. Needs a decision on what happens to it |
| products | `product_types` (see 2a) | **Reusable via rename**; add 4 missing seeds (polo, shorts, denim, frocks) |
| product_types | `product_styles` (see 2a) | **Reusable via rename**. Seed differs: brief wants oversize/regular/raglan only. Existing has Oversize Plain, Oversize Printed, Regular Fit, Crop Top, which came from your earlier message. Orders may reference them, so archive rather than delete |
| colors | `colors` (+ `style_colors` availability) | **Reusable.** Has White, Black (seeded by me from your last message). Missing apple green. `style_colors` (per-style availability) is not in the brief, harmless, but it overlaps the new price table |
| gsm_options, fabrics, fabric_compositions, importers | none | **Missing** |
| sizes per product+type | `size_chart_sizes` per *chart*; charts link to styles per adult/kids via `style_size_charts` | **Needs changing.** Different key. Seeded sizes are adult XS–3XL; the brief wants S, M, L, XL per product+type |
| measurement types + measurements per product+type+size | `size_chart_points` (names) and `size_chart_measurements` (`numeric(6,1)`, cm/in unit per chart, null = placeholder) | **Needs changing.** Same shape, wrong key and **too little precision**: values like 9 3/8 (9.375) or 20 3/4 need 3 decimals, `numeric(6,1)` would round them. Existing rows are all placeholders (null), so nothing real is lost |
| print_types, print_sizes, print_locations | none | **Missing** |
| suppliers | none (Phase 3 proposal only, `vendors`) | **Missing** |
| courier partners / lanes / categories / rates | none; `orders.courier_charge_minor` is a manual number | **Missing** |
| packing_items (supplier, unit price, stock) | none | **Missing.** Note: "stock added from the backend" needs a defined mechanism (see Questions) |
| tshirt_prices, print_prices | none; `order_items.price_minor` is typed by staff | **Missing** |
| global margin % (default 30) | none | **Missing.** Fits as a column on `app_settings` (admin-write RLS already exists) |
| RLS "admin write, staff read", audit trigger, no delete, `archived_at` pattern | Established in Phase 2 (`catalog` migration) | **Reusable as is**: same generator loop and policies |
| Mixed-fraction display, composition sum = 100, price/rate lookup | none | **Missing** (new pure-TS modules + DB checks) |
| Admin CRUD screens | Catalog and Size charts pages are hand-written per table | **Reusable pattern, not reusable code.** ~20 lookup tables need a generic table editor component rather than 20 bespoke pages |

### 2c. What the existing order code depends on (the real constraint)
Orders reference the old catalog directly: `order_items.style_id → product_styles`, `color_id → colors`, `audience`, free-text `size_label`, and a DB trigger that checks size and colour using `offered_sizes()` / `style_size_charts` / `style_colors`. The order form, `src/catalog/sizes.ts` and 8 other files (see Risks) use these names. You said not to change order code yet, so **nothing the order code reads may be removed, renamed or reshaped in Part 2** unless you approve it.

## 3. Proposed minimal-change migration plan (additive, orders untouched)

New migration `…600_reference_data.sql`, then `…700_prices.sql`. No existing column or table is altered except one added column.

1. **Resolve the name collision without breaking orders.** Recommended: **leave the old tables as they are and add the new ones under the brief's names where free, and prefixed names where taken.**
   - New `products` (free name), seeded t-shirt, collar t-shirt/polo, shorts, denim, frocks.
   - The brief's `product_types` is taken, so the new table is created as **`product_variants`** (columns: `product_id`, `name`; seeded oversize, regular, raglan for t-shirt). Admin screens call it "Product type" so the UI matches the brief; only the SQL name differs.
   - Old `product_types` / `product_styles` stay, used only by the current order form, and are marked *legacy* in docs.
   - A later, separate step (when you approve changing order code) maps `order_items` to `products` + `product_variants`, then retires the legacy tables. This is where the rename-in-place alternative would otherwise cost us a risky big-bang change.
   - *Alternative:* rename the old tables in place now (`product_types`→`products`, `product_styles`→`product_types`). Cleaner end state, but it edits 10 files including order code and tests, and conflicts with "do not change order code yet".
2. **Colours:** reuse `colors`; insert apple green; leave White/Black. Per-colour `is_active` via the existing `archived_at`.
3. **New tables (all with `archived_at`, `created_at/updated_at`, audit trigger, RLS staff-read/admin-write, no DELETE):** `categories`, `products`, `product_variants`, `gsm_options`, `fabrics`, `fabric_compositions` (fabric, material, percent; a deferred constraint trigger enforces the sum = 100 per fabric), `importers`, `sizes` (per product + variant), `measurement_types`, `measurements` (`numeric(6,3)`, inches, per variant + size + type), `print_types`, `print_sizes` (per print type), `print_locations` (per print size), `suppliers` (with `supplies` flags: products / prints / packing), `courier_partners`, `courier_lanes`, `courier_categories`, `courier_rates` (partner + lane + category, first-kg and additional-kg minor units, nullable = not set), `packing_items` (supplier FK, `unit_price_minor` nullable, `stock_qty`), `tshirt_prices`, `print_prices` (nullable-free: a row exists only when a price is set).
4. **One added column:** `app_settings.margin_percent numeric(5,2) not null default 30 check (0..1000)`. Existing rows get 30.
5. **Seed exactly the brief's lists**, with the four oversize S–XL measurement rows (marked source "provided by owner"); all prices, air rates, packing unit prices empty. Packing stock 2 / 10 / 50 / 20 seeded as opening stock, supplier left unset (the brief does not say which supplier supplies which item).
6. **Prices:** `tshirt_prices` unique on (product, variant, color, gsm, fabric, size). Importer and category are not in the key, as the brief says; if you later want them to affect price, they become extra key columns. `print_prices` unique on (print type, print size). "No print" is a print type whose price is fixed at 0 by a check.
7. **Existing order data:** untouched. No backfill needed in Part 2, because orders keep their typed `price_minor`. Pricing snapshots (margin %, courier charge breakdown, weight, manual-price reasons) are a later orders step that adds columns to `orders`/`order_items`; old orders will have these as null and keep displaying their stored totals.
8. **UI:** one generic admin "table editor" (list, add, edit, deactivate, inline errors, staff read-only) driven by a small per-table config, plus grid editors for prices, courier rates and measurements. New nav group **Settings / Reference data**. Fractions: parse "19 3/4", "9 3/8", "20.5"; show as mixed fractions to 1/8 (stored exact as decimal).
9. **Tests:** PGlite tests for the sum-to-100 rule, RLS (staff read, admin write, anon none, no delete), audit rows, seeds; unit tests for fraction parse/format round-trip, composition validation, t-shirt/print price lookup (including "missing price" result) and courier rate calculation (first kg + ceil(extra kg) × additional, override requires reason); UI tests for the generic editor; extend a real-stack script.

## 4. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Two parallel catalogs (legacy + new) until orders are migrated | Confusing for admins and developers; sizes/colours defined twice | Label legacy pages clearly; hide legacy "Catalog" and "Size charts" nav only after the orders step; one follow-up step to converge |
| The brief's sizes (S–XL per product+variant) differ from the adult-chart model the order form enforces | Order form keeps offering the legacy sizes until migrated | Accepted; documented. No behaviour change in Part 2 |
| `numeric(6,1)` precision in legacy measurements | Not applicable to new table (uses 3 decimals) | New table only |
| Adult/kids (legacy) vs category unisex/men/women (new) | Orders can't yet record a category | Decision needed (Question 3) |
| ~20 admin tables means a lot of CRUD surface | Bugs / inconsistent UX | Generic editor + config, one RLS/audit generator, tests at the generic level |
| Sum-to-100 enforcement with row-level inserts | Inserting rows one by one violates the rule midway | Constraint trigger `deferrable initially deferred` + a `save_composition` RPC that replaces the rows atomically |
| Price-table key explosion (product × variant × colour × GSM × fabric × size) | Hundreds of rows to enter by hand | Grid/bulk entry UI in Part 2 is minimal (add row, copy row); bulk fill is a follow-up |
| Deactivated values must remain valid for history | If FKs reference rows, deactivation must not break them | Soft-delete only (`archived_at`); FKs `ON DELETE RESTRICT`; lookups in pickers filter archived, history joins don't |
| Seed differences (old styles vs brief's types) | Existing local orders reference "Oversize Plain" etc. | Not touched in Part 2 |
| Hosted DB state unknown | If real orders exist there, rename-in-place would be riskier | Additive plan is safe either way |
| Edge Function runtime unverified on Deno (pre-existing) | Not affected by this work | Unchanged |

## 5. Questions I need answered before Part 2

1. **Naming:** accept the additive plan (new `products` + `product_variants`, legacy tables kept), or do the in-place rename and let me touch the order code mechanically?
2. **Has any migration been pushed to a hosted Supabase project, and does it contain real orders?** (Local data is all test data and can be reset.)
3. **Category (unisex/men/women) vs the existing adult/kids:** keep both for now (adult/kids stays for the legacy size check), and add category to products/prices later with orders? Or should categories also drive size availability?
4. **Packing items:** "stock added from the backend" — is a simple editable on-hand number with an audit entry fine for now (no purchase receiving yet), and which supplier goes with each of cloth tag, tag code, ziplock bag, courier bag? I will leave supplier empty if you don't say.
5. **Legacy seed:** OK to leave Oversize Plain / Oversize Printed / Crop Top / Regular Fit in the legacy table untouched (only the new `product_variants` follows the brief)?
6. **Measurement "types" scope:** the brief says types are shoulder width, chest width, body length, sleeve length, but the owner data is only for t-shirt > oversize. OK that other products/variants have no sizes or measurements until an admin adds them?

Part 2 starts only after you reply.
