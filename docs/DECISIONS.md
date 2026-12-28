# DECISIONS

Newest first. Planning detail lives in [PLAN.md](PLAN.md) and [SCHEMA.md](SCHEMA.md).

## Reusable products and per-item pricing (2026-12-25)

Migrations `20261225000100_independent_sizes_locations.sql` and `20261225000200_product_pricing.sql`. Replaces the t-shirt and print price lists, and the order-level margin, for new orders.

- **Sizes and print locations are shared lists.** Sizes no longer belong to a type, nor locations to a print size. Rows with the same name were merged and every reference repointed. Measurements stay per type.
- **Cost** = average price paid on receipts for the blank garment, each print (by print size, across all artworks) and the packing. A component never received with a cost has no cost: the price is then typed, never guessed.
- **Item price** = one price (defaults to the loaded product's price, else the cost) plus a margin: a markup on that price, or a fixed amount. Default margin: the loaded product's, else Settings. Ticking packaging never changes a price already filled in.
- **Products** (`catalog_products`, page `/catalog`) match an order item on type, colour, GSM, fabric, size and each print's size and location. Artwork and packaging are not part of the match. An unmatched item has "Save as product", ticked by default. Editing an order item never changes the product. Staff can add products from an order; only admins edit them.
- **Orders** have no margin of their own. Orders saved earlier keep their order margin and totals; their items carry none.
- **Extra packing** is charged at the average purchase cost of the chosen items and can be replaced by any amount, including 0. With no recorded cost the amount is typed.
- **No price list.** The Price list page (packing prices and price history) is removed. The old price tables and their audit history stay in the database, unused.
- The old price tables remain in the database (history) but are no longer read for new orders. Staff can see component costs.

## Upgrade 2 — Recipes, transfer stock, reservations and availability (2026-12-19, not yet merged)

Migration `20261219000200_recipes_reservations.sql`. Legacy (attribute-based) order lines, their prices and their stock numbers are unchanged; the whole existing orders/inventory/hardening test set still passes.

- **Orders are now built from products.** A new order line picks design > product > colour > size (a sellable variant). The line stores the SKU, product name and recipe version it was saved with. The older "custom garment" line stays as an advanced option; existing orders keep theirs. A product line is never edited in place: cancel it and add a new one.
- **Recipes** are per sellable product (a design on a garment type and audience), so one recipe serves every colour and size. Lines: one blank garment (GSM + fabric; colour and size come from the variant), at most one print transfer (a print size of the design's technique) and any packing, each used per item, once per order or once per shipment (a packing item must be used the way Reference data sets it up). Versions: admins save a draft (`save_recipe_lines`) and publish it (`activate_recipe`); the previous version is retired. Published versions never change and have no client write access. A product with no published recipe cannot be ordered, and the order form says so.
- **Pricing is unchanged.** A product line fills the same garment/print/packing columns an older line uses, so the existing Price list, manual-price rule and margin apply. Price lists by variant, channel and date are a later increment.
- **Transfers are stock by design.** `transfer_movements` is an append-only ledger (receipt by staff, adjustment by admin with a reason) keyed by design + print size. The older print stock (print type + size) remains for older orders.
- **Reservations.** Saving an order reserves the recipe's inputs (`stock_reservations`, one row per line and input; per-order and per-shipment inputs once per order). Editing an order re-syncs them (quantities update, removed inputs are released). A reservation is released or consumed exactly once and never changes afterwards (database guard). Cancelling a line or order releases; **dispatching consumes (interim rule)** until the production step exists, which will consume when an item is pressed. Clients cannot write reservations.
- **Shortages never block an order.** Available can go negative; the order form warns ("Not enough in stock ... you can still save the order") and Inventory > Availability flags the line as Short. A backorder status per line is not built yet; the warning and the negative available figure are the signal.
- **Availability** = on hand (received + adjusted − older-order use − consumed) − reserved. Inbound and On hold are shown as 0 until purchasing and returns exist. Product lines are excluded from the older `stock_levels` view so nothing is counted twice.
- **Per-shipment** inputs are treated as per order for now (an order has one parcel).
- **Not built yet:** production (operator, quality check, rework/scrap, consuming at press), purchase orders and receipts, price lists by variant, returns.

## Upgrade 1 — Customers, designs/products/variants and product pictures (2026-12-19, not yet merged)

Migration `20261219000100_customers_products_images.sql`. Additive: no column or row of an existing table is changed except `orders.customer_id` (new, nullable).

- **Customers.** One live customer per phone number. The match key is the last 9 digits (`phone_key()`), so `0771234567`, `+94 77 123 4567` and `077-123-4567` are the same person; the same rule is in `src/customers/phone.ts`. A new order attaches the customer with that number or creates one (trigger, so it works for any client). Orders keep their own copy of name, phone and address; editing a customer never changes an old order, and an order never overwrites saved customer details. Staff add and edit customers; only admins deactivate. The order form offers "Use these details" for a returning number. Existing orders are back-filled (one customer per number, most recent name/address) with the user triggers on `orders` switched off for that one statement so closed orders are not edited and the audit log is not flooded.
- **Product model.** `designs` (artwork + print technique), `sellable_products` (design on a garment type + audience: unisex, men, women, kids) and `sellable_variants` (product + colour + size, with a generated immutable SKU). A sellable variant is deliberately not a blank-garment stock line; several designs can use the same blank. Admin writes, staff read. Nothing is deleted; deactivate instead. A variant's product, colour and size cannot change (deactivate and add a new one). Existing orders do not use these tables yet.
- **Product pictures.** Private bucket `product-images` (PNG/JPEG/WebP, 5 MB, no SVG), viewed through 1-hour signed links made with the user's own session. Metadata is in `product_images`: one owner (design, product or variant), kind, alt text, order, cover flag, up to 12 per item, first image is the cover. Storage names are `owner-kind/owner-id/new-uuid.ext`, generated by the app and enforced by a table check and the storage policy. Staff and admins can add and remove pictures; cover and order change only through `set_cover_image()` / `reorder_images()` (one transaction, audited). Remove = archive the row (history stays) then delete the file; each file belongs to one row, so removing never breaks another product, and archiving a design/product/variant never touches its files. A failed record insert removes the just-uploaded file; a failed file delete only leaves an unused file whose name is still in the archived row. Pictures are optional everywhere. Upload progress uses the Storage endpoint directly with the user's token (supabase-js has no progress callback).
- **Open points.** Customer merge (two numbers, one person) is not built. Orphan-file cleanup is a manual admin task for now.

## Dashboard greeting, stat strips, collapsible order panels (2026-12-16)

Asked for after looking at a reference dashboard; no new data or features.
- **Greeting.** The dashboard heading is "Good morning / afternoon / evening, <first name>". The first name is the first word of the signed-in profile's display name. The time of day comes from the **shop's time zone** (Settings), not the device: 05–11 morning, 12–16 afternoon, otherwise evening. The line under it is built only from stored counts, e.g. "You have 3 orders to start, 1 to dispatch and 2 low-stock lines." It reuses the same queries and low-stock rule as the cards. Buttons on the right: Inventory and New order. Logic and tests: `src/dashboard/greeting.ts`.
- **Stat strips.** Each group (Needs action, Orders by status, Low stock) is one joined card of cells with divider lines. Each cell has an icon chip and an accent colour from the existing tokens. Hover or keyboard focus gives the reference look: an inset tinted panel fades and scales in, the icon tilts, an arrow badge appears beside the number, and the number lifts 2 px. Press scales it down slightly. The motion is off under `prefers-reduced-motion`; on touch screens the arrow is always shown. Links, aria-labels and the warn/danger meaning are unchanged; warn and danger now colour the number instead of the whole card. **No sparklines:** history per status is not stored, so a trend line would be invented.
- **Order view spacing.** The page had no wrapper, so its sections sat flush; it now uses the normal `stack` gap. Totals moved into their own card under Items.
- **Collapsible panels** (`src/components/Panel.tsx`) on the order form (Order details, Items, Extra packing, Courier) and the order view (Order details, Items, Move this order on, History). The toggle is a button inside the `h2` with `aria-expanded`/`aria-controls`. Info buttons stay outside the toggle, and a closed panel shows a one-line summary (customer, item count, courier charge…). All panels start open, and the open/closed state is not remembered. The body is hidden, not unmounted, so nothing typed is lost. **A submit that fails reopens every panel containing an error.** Totals and the form buttons are never collapsible.
- Checked in Chrome at 1280, 768 and 390 px: hover state, no horizontal overflow, 12 px gaps between order view panels, collapse on both pages.

## Part 7 — Hardening and verification before hosted deployment (2026-12-16)

No new features. Findings first, then fixes.

**Security review findings.**
- All 37 public tables have RLS enabled **and forced**, each with at least one policy. `anon` has no table grants, and no API role has DELETE or TRUNCATE. The staff and admin policy matrix matches the brief. Views are `security_invoker`. Every SECURITY DEFINER function pins `search_path`.
- `is_active_user()` and `is_admin()` require `is_active`, so a deactivated user loses access at the next request.
- **Secret values:** the local service-role key, secret key, JWT secret and S3 secret were not found in `dist/`, in tracked files or in git history (scanned for the values, plus `git log -S`). The `sb_secret_` text in the bundle is supabase-js checking key prefixes. The bundle contains only the anon key, which is public by design. There are no password columns and no `console.*` calls in src or the functions.
- **Gaps found:**
  - Three helpers had a mutable `search_path`.
  - Trigger functions were executable through the API by `anon` and `authenticated`.
  - Helper functions were executable by `anon`.
  - There were no security headers on Vercel.
  - The README was out of date.

**Fixes.**
- New migration `20261212001200_hardening.sql`; no applied migration was edited. It pins `search_path` on `audit_immutable`, `set_updated_at` and `order_transition_allowed`, and revokes execute on every trigger function from `public`, `anon` and `authenticated`. It also revokes `stock_key`, `_packing_key` and `order_transition_allowed` from `anon`, and stops future functions being executable by `anon` by default. After this, `anon` can execute only `public_branding()`.
- `vercel.json`: CSP (self plus `*.supabase.co`; no inline script; `frame-ancestors 'none'`), X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy and HSTS.
- Accessibility found in the browser audit:
  - The phone drawer now moves focus into the menu, closes on Esc, returns focus to the menu button and makes the page behind it inert.
  - Checkboxes and radios have a visible focus ring.
  - Placeholder text meets contrast.
  - The Users table becomes cards on phones.
- Guardrail tests in `db-tests/hardening.test.ts` (4 of them fail without the migration). There is also a real-stack `integration/settings-e2e.mjs` (`npm run test:e2e:settings`) covering storage rules, settings writes, audit and function rights.
- The README is rewritten as the deployment guide. `docs/SETUP.md` now points to it.

**Verification (exactly what ran).**
- Typecheck, lint and build: clean.
- `vitest`: 35 files, 425 tests passed. This includes the UI changes above and was run with `--maxWorkers=2`. Earlier runs while dev servers were busy had worker start-up timeouts; those files passed when re-run alone.
- Real local stack, with `supabase db reset` before each script:
  - `test:e2e` 43, catalog 12, reference 23, orders 63: 0 failures.
  - `test:e2e:settings` 24: 0 failures.
- Chrome, at 390, 768 and 1280 px, on the built app served with the vercel.json headers. The CSP was widened to localhost for this local run only.
  - Pages: sign-in, dashboard, orders list and form, inventory, price list, reference data, settings and users.
  - 0 console errors and 0 CSP violations. No horizontal overflow, one `h1` and one `main` per page, and every control labelled.
  - Tables become cards at 390 px. Keyboard drag reorder works. Tab order and focus rings are correct.
  - The text contrast scan passes, except a decorative breadcrumb "/" that is hidden from screen readers.

**Not verified.**
- Anything on hosted Supabase or Vercel.
- Edge Functions running on Deno (never booted here).
- The CSP against a real `*.supabase.co` project.
- Email delivery (invites, resets).

**Left for the owner to decide.**
- Staff can currently see the margin, and the cost per unit and supplier on stock receipts.
- `citext` sits in the public schema (harmless; left alone).
- The branding bucket is public by design.
- Backup tier and SMTP provider.

## Part 6 — Dashboard and Settings (2026-12-15)

Built: migration `20261212001100_settings_branding.sql`; `/` Dashboard (replaces the placeholder); `/settings` (admin only); logo in the nav and on the sign-in page; the global margin moved from Reference data to Settings.

Quick check results (before building):
- **Margin was already a single global, admin-editable setting**: `app_settings.margin_percent` (one row, default 30), writable only by admins (row policy). Each new order copies it at creation (`orders_before_insert`), so changing it never alters saved orders; this was already covered by a PGlite test and now also by one that changes it as an admin through the settings write path. No schema change was needed, only a new place to edit it (the Reference data "Margin" tab is gone).
- **Settings that existed in the database but had no screen:** business name, currency code, currency decimals, time zone. **Missing and added:** logo (`logo_path`), display preference (`date_format`: day first / month first / year first), and the Settings page itself.

Dashboard decisions:
- **Counts come from the database.** `dashboard_counts()` (SECURITY INVOKER, so RLS applies) returns order counts by status; a test compares it with a direct `group by` over `orders`. Counts are not computed from a paged list, so they cannot be cut off at 1,000 rows.
- **"Needs action" = New (to start), Ready (to dispatch), Dispatched (to complete).** In progress is being worked on, so it is not a waiting state. A "COD cash not collected" card was left out: its number would not match any existing filtered list.
- **Low stock uses the same rule and the same code as the Inventory page** (`stockRows` / `lowStockRows` in `src/inventory/stock.ts`): *short* = below zero, *low* = at or below the line's alert (an alert of 0 means off). Lines with no alert only show when short. Packing items with no stock yet count as 0 on hand.
- **Every card links to a filtered list:** `/orders?status=…` and `/inventory?kind=…&low=1` (Inventory now reads those parameters; "Show all lines" clears the filter).
- Only stored data is shown: no revenue, profit or trend figures.

Settings decisions:
- **Each setting is labelled:** margin = new orders only; currency code = new orders only (orders keep the currency they were saved with; nothing is converted); time zone = new orders and display (decides "today" for new orders and how times are shown); business name, date style and logo = display only. Currency decimals are shown in the tip but not editable, because prices are stored in those units.
- **Logo.** PNG, JPEG or WebP, up to 512 KB, **no SVG** (it can carry script). The browser checks the declared type, the size and the file's actual first bytes (a renamed file is refused); the bucket enforces size and types again on the server. Flow: choose, preview ("Not saved yet"), upload under a fresh name `logo/<uuid>.<ext>`, point `app_settings.logo_path` at it, then delete the old file. If pointing the setting fails, the new file is removed and the old logo stays. Remove resets to the default letter mark. No storage key is used in the browser; only the user's own session.
- **The `branding` bucket is public** (deviation from "authenticated read"): the sign-in page shows the logo before anyone is signed in. It holds nothing but the logo. Storage policies: authenticated users can read; only admins can insert, update or delete. The sign-in page gets the name and logo path through `public_branding()`, which returns only those two columns, so the settings table is not opened to anonymous users.
- **RLS:** unchanged row policy on `app_settings` (active users read, admins write) with the two new columns added to the admin-only column grant. Every change is audited by the existing `audit_row` trigger (actor, old and new values of only the changed columns). Staff cannot see the Settings menu item, `/settings` shows "Only administrators…", and the database refuses their writes.
- **Date style** is applied to the order list, order detail and its history; other screens that show ISO dates were not touched.
- Nothing from Parts 1–5 was rebuilt; Orders, Inventory and Reference data changed only where noted here.

Known gaps: no audit entry for the logo *file* itself (the `logo_path` change is audited); an orphaned file can remain if deleting the old one fails after a replace (harmless, not cleaned up); currency decimals cannot be changed.

## Part 5 — Packing scope, default packing, margin on items only (2026-12-13)

Problem: with several items on an order, the courier bag must be counted once, not once per item.

Decisions:
- **Each packing item is either per item or per order** (`packing_items.per_order`, set in Reference data → Packing). Per-item packing can only be added on an order item; per-order packing (only the courier bag, as you confirmed) can only go in "Extra packing for this order". The pickers show only the right kind and the database refuses a wrong one with a clear message. Lines already saved on an order are kept even if an admin later changes an item's scope.
- **"Add automatically"** (`add_by_default`): ticked per-item packing is pre-filled (quantity 1) on every new item card; ticked per-order packing is pre-filled once on a new order. Staff can change or remove it. Seeded: courier bag is per order and added by default; the other three are per item and not added by default (tick them if you want).
- **Margin is on item prices only.** Extra packing and the courier charge are added at their price. Total = items + margin + extra packing + courier. Orders saved earlier by Part 4 keep the margin they were saved with.
Verification (2026-12-13): typecheck 0, lint 0, build 0 (no service-role string in `dist/`), `npm test` 28 files / 376 tests passed (new: scope rules, grandfathering, margin on items only in PGlite; picker filtering and defaults in the order form), four real-stack e2e scripts ALL PASSED (orders script now also checks scope and the new margin). Not verified: visual check in a browser.
- If a packing item is sometimes per item and sometimes per order, create it twice under two names (stock then splits); a third "either" scope was not built.

## Part 4 — Price list, inventory and extra packing (2026-12-12)

Built: migration `20261212000900_inventory.sql`; `/prices` (Price list), `/inventory` (Inventory), an "Extra packing for this order" panel on the order form; prices and stock removed from Reference data.

Why: the Reference data screen mixed what an item *is*, what you *bought* and what you *charge*, so adding stock meant duplicating items. Now each lives in one place.

Decisions:
- **Reference data = definitions only.** A packing item is listed once. The editable `stock_qty` column is gone; the counts the owner listed became opening-stock adjustments in the ledger. `packing_items.supplier_id` stays in the table but is unused (suppliers are recorded per receipt).
- **Price list** holds what customers are charged: t-shirt prices as a colour x size grid per product type + GSM + fabric (with "Fill" for a column), print prices per print type x print size, and the price charged for each packing item. Blank = no price (orders then ask for a manual price with a reason). Clearing a price deactivates it. Saves are a batch of row writes, not one transaction; if one fails, the screen says how many were saved. The margin stays under Reference data.
- **Stock is an append-only ledger (`stock_movements`)** for blank garments (same key as a t-shirt price: product type, colour, GSM, fabric, size), print work (print type + size) and packing items. Receipts (staff or admin): quantity > 0, optional supplier, optional cost per unit, date. Adjustments (admin only): signed quantity and a required reason. No update or delete for anyone; a mistake is corrected with an adjustment. Every row is audited with the actor.
- **Stock on hand is derived, never typed:** `stock_levels` = receipts + adjustments - what non-cancelled orders use (1 garment per item, 1 print per printed item, item packing and order extras by quantity). Because it is derived, cancelling an order or an item gives stock back with no extra code. Stock may go negative (shown as "Short"); orders are never blocked by stock, the order form only shows what is in stock. Legacy orders do not use stock.
- **Buying the same item again = another receipt on the same stock line**, possibly from another supplier at another cost. Cost per unit (what you paid) is kept on receipts; the price charged to customers is on the Price list. Profit reporting can use both later.
- **Low-stock alerts** per stock line (admin sets "alert at or below"; 0 = off).
- **Extra packing on the order** (e.g. courier bag): lines on the order itself, priced like item packaging with a price snapshot, a manual price + reason when an item has no price, editable until dispatch. **Margin is on item prices only** (changed in Part 5 after you said so): total = items + margin + extra packing + courier.
- Not done: automatic cost-of-goods or profit reports, stock for legacy orders, a stock take (count) screen.

Verification (2026-12-13): `npm run typecheck` 0, `npm run lint` 0, `npm run build` 0 (no service-role string in `dist/`), `npm test` 28 files / 370 tests passed (new: 17 PGlite tests for the ledger, stock levels, RLS, append-only, extra packing; unit tests for stock keys, extras quote/validation/payload; UI tests for Price list, Inventory and the extra-packing panel). Real stack, `supabase db reset` before each script: `test:e2e`, `test:e2e:catalog`, `test:e2e:reference`, `test:e2e:orders` (now also covers receipts, adjustments, append-only, stock use and return on cancel, extra packing) all ALL PASSED. One earlier full run hit worker start-up timeouts because a stale test run was still alive; after stopping it the clean run passed.
**Not verified:** any visual/responsive check in a browser (Chromium cannot start in this WSL distro): the Price list grids and Inventory tables on phone widths and focus order are only covered by component tests. Nothing pushed to a hosted project.

## Part 3 — Pricing connected to orders (2026-12-12)

Built: migration `20261212000800_order_pricing.sql` (new order/item columns, pricing triggers, replaced `save_order`), `src/orders/quote.ts` (live quote mirroring the database), a rewritten order form (dependent selects, per-part price breakdown, manual price prompts, courier section, live subtotal/margin/courier/total), and order detail showing the breakdown, manual flags, packing snapshot, margin and courier source.

Decisions:
- **The database prices the order; the browser only previews it.** Triggers compute t-shirt, print and packaging prices from the chosen product type + colour + GSM + fabric + size, print type + print size, and packing lines x quantity, using the same rules as `src/reference/pricing.ts`. Clients can no longer write `price_minor`, `courier_charge_minor` or any totals. The live quote may differ from the saved result only if prices change between preview and save; the saved values win.
- **Snapshots.** Each item stores its t-shirt/print/packaging prices and a packing snapshot (name, quantity, unit price). The order stores the margin % (taken from the global setting when the order is created and never changed afterwards), the margin amount, and the courier partner/lane/category, weight, first-kg and additional-kg rates, extra kg and charge. Changing a price, the margin or a rate later does not change an existing order. An item is repriced only when something that decides its price changes; editing design text or notes does not. The e2e script proves this against the real stack.
- **Total = subtotal + margin + courier.** Margin = global % of the subtotal, half-up in integer minor units. Cancelled items drop out until the order is cancelled, which freezes the totals.
- **Missing prices are never guessed.** A missing t-shirt, print or packaging price (including a packing item with no unit price) blocks the save with a clear message unless staff enter a manual amount for that part plus a reason (one reason per item). A manual amount is refused where a catalog price exists. Manual parts are flagged on the order. A missing courier rate blocks the save unless a manual charge with a reason is entered; there is no silent zero.
- **Courier**: lookup by partner + lane + category, `first kg + additional kg x ceil(extra kg)`, weight typed by staff (up to 3 decimals).
- **Older orders are kept as they were.** Existing orders become `pricing_mode = 'legacy'`: margin 0, typed prices, courier charge as saved. They show as before, only their details (customer, contact, address, payment, tracking, note) can be edited, and their items and courier are read-only. The old style/size-chart item columns remain nullable for them. New orders are always `catalog`.
- **Packing stock is not deducted by orders.** Stock is an editable number, not a ledger, so deducting automatically would drift. Revisit with the inventory phase.
- Only admins can change the margin (existing `app_settings` rule); staff cannot.

Verification (2026-12-12): `npm run typecheck` 0, `npm run lint` 0 errors and 0 warnings after removing one unused directive, `npm run build` 0, `npm test` 24 files / 323 tests passed (includes 43 PGlite DB tests for order pricing, snapshots, manual prices, courier, status rules, RLS, audit and a legacy-migration test; unit tests for the quote, validation and payload; OrderForm and order page UI tests). No service-role string in `dist/`.
Real stack (`supabase db reset` before each script): `test:e2e` (Phase 1), `test:e2e:catalog`, `test:e2e:orders` (rewritten: 49 checks incl. server pricing, snapshots after price/margin/rate changes, missing/manual prices, courier rate/override, lifecycle, audit) and `test:e2e:reference` all ALL PASSED. The Phase 1 and reference scripts need a freshly reset database without the dev admin or earlier order data; run them in that state.
**Not verified:** any visual/responsive check in a browser (Chromium cannot start in this WSL distro), so layout of the new item card and courier section on phone/tablet/desktop, and focus order, are unchecked beyond component tests. Nothing has been pushed to a hosted project.

## Part 2 — Admin-managed reference data and price tables (2026-12-12)

Built: migrations `20261212000600_reference_data.sql` and `20261212000700_pricing_data.sql` (23 new tables, RLS, audit, seeds, `save_fabric_composition()` RPC, `app_settings.margin_percent`), `src/reference/` (fractions, composition, pricing lookups, data layer, generic table editor, composition panel, measurements grid) and the **Reference data** page (`/reference`). Assessment and plan: [ASSESSMENT.md](ASSESSMENT.md). **Order code was not changed**; orders still use their typed prices and the older Catalog.

Decisions:
- **Additive, as you approved.** The brief's *product* = `products` (new); its *product type* (oversize/regular/raglan) = `product_variants`, because `product_types` is already the legacy table. The UI says "Product types". Legacy `product_types`, `product_styles`, size charts and `style_colors` stay for the order form and are labelled "(older)" in the nav. `colors` is shared (apple green added; White/Black already existed). Converging orders onto the new tables is a later step.
- **Defaults taken for questions you did not answer** (change any of them): adult/kids stays legacy and categories are only a lookup list, not in any price key; packing items have no supplier; legacy styles untouched; sizes and measurements exist only for t-shirt > oversize (your data), other product types have none until an admin adds them.
- **Everything is admin-configurable, nothing is hard-coded in the app.** Staff read-only, admin add/edit/deactivate, no DELETE for anyone. Deactivation sets `archived_at`; deactivated values leave pickers but stay readable and referenced (tested). All writes are audited with the actor.
- **Fabric composition** lives in `fabric_compositions` (material + percent). It can only be written through `save_fabric_composition()` (admin), which validates and replaces the lines atomically, archiving old lines. A deferred constraint trigger refuses any state where a fabric's live lines do not total exactly 100 (checked even for owner-level inserts). `materials` (polyester, cotton) is its own lookup list. Percent is `numeric(5,2)`; the UI uses exact hundredths math.
- **Measurements** are inches in `numeric(7,4)` (exact to 1/16). Input accepts `19 3/4`, `19-3/4`, `9 3/8`, `20.5`; denominators 2/4/8/16 only; display is a mixed fraction when exact to 1/16, else a decimal. Your t-shirt > oversize values are seeded exactly as given (S/M/L/XL).
- **Price keys.** `tshirt_prices`: product type + colour + GSM + fabric + size (one live price per key; deactivating frees the key). `print_prices`: print type + print size; location is not in the key. "No print" is a print type flagged `is_none`: it cannot have sizes, so it cannot have a price, and lookup returns 0. Courier rates: one row per partner + lane + category; null = not set.
- **Seeded exactly the listed values and no prices**, with these judgement calls to confirm: (1) print sizes A2-A6 and the five locations were listed once, so they are seeded for each real print type and each size (15 sizes, 75 locations), editable; (2) suppliers ceylonwholesaler and online thoga kade have all three "supplies" flags off, because which one supplies what was not stated; (3) **the domestic rate example (first kg Rs 400, additional kg Rs 100) is entered for all four domestic categories** and tagged "Owner example" in the rate note; air has no rows; (4) packing stock 2/10/50/20 is opening stock, unit prices and suppliers empty; (5) the global margin defaults to 30 (admin-editable on the Reference data > Margin tab).
- **Pricing helpers** (`src/reference/pricing.ts`) implement lookup only: t-shirt, print, packaging sum, courier (first kg + additional kg x extra kg rounded up to whole kg, override requires a reason), margin (half-up integer math) and totals. A missing price returns a `missing` result with a message; nothing guesses. They are tested but **not wired into the order form or order snapshots yet**.
- **Packing stock** is an editable number (admin, audited), not a ledger; receiving purchases comes with the inventory phase.
- One generic table editor drives most screens from a config (`src/reference/config.ts`); fields that define a record's identity (e.g. the parts of a price key) are chosen on creation and fixed afterwards; to change a key, deactivate and add a new row.
- The older Catalog page still says "link a chart on the Catalog page" because orders still depend on it.

Verification (2026-12-12): `npm run typecheck`, `npm run lint`, `npm test` (23 files, 289 tests: 24 new DB/RLS/seed tests on PGlite, 40 new unit tests for fractions, composition sums and price/rate lookup, 11 new page tests) and `npm run build` all exit 0. `dist/` has no service-role string; bundle ~215 kB gzip.
Real-stack (`supabase db reset`, then four scripts): `npm run test:e2e` (Phase 1), `test:e2e:catalog`, `test:e2e:orders` and the new `test:e2e:reference` (`integration/reference-e2e.mjs`, through real Auth + PostgREST: seed lists, staff read-only, no delete, duplicate names, exact fractional measurements, composition RPC accept/reject/staff-denied/direct-insert-denied, rates and empty prices, margin admin-only, price uniqueness, audit) all ALL PASSED. Added `npm run dev:seed-admin` (local throwaway admin) because every `db reset` wipes local users.
**Not verified:** any visual/responsive check in a browser (Chromium still cannot start in this WSL distro), so the layout of the reference-data tabs and tables on phone/tablet/desktop and focus order are unchecked beyond lint and component tests. Large price tables have no bulk entry; each price is added one row at a time.

## Phase 4 — Order management (2026-12-12)

Built: migration `20261212000500_orders.sql` (`orders`, `order_items`, triggers, RLS, `save_order()` RPC), `src/orders/` (types, totals, transitions, validation, search, data hooks, `OrderForm`), pages **Orders** (`/orders`: search, filters, sort, pagination), **New order** (`/orders/new`), **Order detail** (`/orders/:id`) and **Edit** (`/orders/:id/edit`). Schema in [SCHEMA.md](SCHEMA.md).

**The order-total rule** (the brief said it was in this file; it was only in PLAN.md §5, so it is recorded here): `items total` = sum of item prices excluding Cancelled items; `order total` = items total + courier charge. Integer minor units only. Enforced by triggers and a CHECK, mirrored in `src/orders/totals.ts`. A cancelled order keeps the totals it had when it was cancelled.

Decisions:
- **Plain order fields instead of a `customers` table.** Your field list puts name, address and contact number on the order, so the proposed `customers` table is not built; "customer" filter = name search. Revisit if you want repeat-customer lookup.
- **No stock/inventory link yet.** Items name a style, colour and size from the catalog. Reservation/deduction is Phase 3+; nothing here touches stock.
- **Statuses.** Order: New → In progress → Ready → Dispatched → Completed, plus Cancelled; also Ready → In progress (to fix an item) . Cancel allowed from any unfinished state with a reason. Item: To Do ⇄ Done, either → Cancelled (terminal). Rules are in the database (so they hold for any client) and mirrored in `transitions.ts`: Ready needs every active item Done; Dispatched needs a tracking number; COD completion needs "cash collected" (the Phase 0 default for "Completed"); the last open item cannot be cancelled alone; items change only in New / In progress; Completed and Cancelled orders are read-only. **Admin reopen of a completed order is not built.**
- **COD collection** is one timestamp (`cod_collected_at`) set with a button, not the full collected/remitted/failed enum from the proposal.
- **Adult/kids is a field on each item** (needed to pick the size chart); not in your list but sizes cannot be constrained without it.
- **Size and colour are checked in both places**: the form offers only `offeredSizes` / `offeredColors`, and a DB trigger re-checks on insert and whenever style, group, size or colour change. Editing an old item's price does not re-check, so a later catalog change never blocks an unrelated edit.
- **Colours: White and Black were seeded** (you named them) and marked available for all five styles as a starting point. Per-style availability was not given to me, so this is an assumption an admin can change on the Catalog page. **Nothing else is seeded: no style is linked to a size chart, so the order form offers no sizes until an admin links charts (Catalog page).** That is the intended "constrained by the catalog" behaviour, not a bug.
- **"Design / product option"** is a free-text field (≤120 chars); **Design ID** is optional free text even for in-store designs. **Ordered date** defaults to today in the shop time zone, can be back-dated, cannot be in the future, and cannot be changed after creation. **Completed date** is stamped by the server on completion.
- **Phone validation** is deliberately international-lenient (optional `+`, spaces/dashes/brackets, 7–15 digits), not Sri Lanka-only; tighten if you want a national format.
- **Edit = one atomic RPC.** `save_order` creates or edits the order and its items in one transaction. Removing a saved item in the form marks it "will be cancelled" (undoable until save); it is cancelled, never deleted. The form sends the `updated_at` it loaded; a stale form is rejected rather than overwriting someone else's change. Concurrent edits to *items* are not detected beyond that.
- **Staff can create, edit and cancel orders**; there is no delete for anyone. Admins also see an order's history (audit entries; staff cannot read `audit_log`).
- **Audit:** both tables use the generic `audit_row()` trigger. I replaced that function (`create or replace`) to label status changes `transition` and cancellations `cancel`; other tables' entries are unchanged. No credentials exist in these tables. Note the audit log stores customer name, address and phone like the order itself, admin-read only.
- **List queries are server-side** (filters, sort, 20 per page, exact count) and the filter state lives in the URL. Search text has filter syntax and LIKE wildcards stripped before it reaches PostgREST (`cleanSearchText`, unit-tested and checked against the real stack). Searching by item design ID is not supported.
- Sanity cap on money fields: 10,000,000,000 minor units (DB check and form).

Verification (2026-12-12): `npm run typecheck`, `npm run lint`, `npm test` (20 files, 214 tests: 27 new DB/RLS/trigger tests on PGlite, 33 new unit tests for totals, validation, transitions and search, 9 form tests, 14 page tests) and `npm run build` all exit 0. Vitest `testTimeout`/`hookTimeout` raised to 60 s because each DB test boots a fresh PGlite and parallel load made two tests exceed the 10 s default (they passed alone). `dist/` contains no service-role string. Bundle size not re-measured (Vite still warns >500 kB raw).
Real-stack (local Supabase CLI, `supabase db reset` then all three scripts): `npm run test:e2e` (Phase 1) ALL PASSED, `npm run test:e2e:catalog` ALL PASSED, new `npm run test:e2e:orders` (`integration/orders-e2e.mjs`) 33/33 through real Auth + PostgREST: create via `save_order`, derived total, catalog size rejection, status rules, COD, completed read-only, cancel cascade, list filters/search/sort/pagination as the app builds them, edit, stale-form rejection, audit. (The Phase 1 script uses fixed emails, so it only runs on a freshly reset database.)
**Not verified:** any visual/responsive check in a real browser (Chromium still cannot start in this WSL distro; see Phase 2 note), so layout at 375/768/1280 px and keyboard focus order are unchecked beyond lint (jsx-a11y) and the component tests; the Deno Edge runtime (unchanged by this phase).

## Phase 2 — Product catalog and size charts (2026-12-12)

Built: migration `20261212000400_catalog.sql` (9 tables, RLS, audit triggers, `offered_sizes()`, seed config), `src/catalog/` (types, constraint logic, data hooks), **Catalog** page (`/catalog`: size/colour preview, styles with per-audience chart link and colour availability, colours, product types) and **Size charts** page (`/size-charts`: chart tabs, size availability, measurement grid, add chart/size/measurement name). Both pages are read-only for staff; admin gets the edit controls.

Decisions:
- **Styles and charts are decoupled.** The order-form options (Raglan, Oversize Plain, Oversize Printed, Regular Fit, Crop Top) are rows in `product_styles`; charts are separate rows with an adult/kids `audience`; `style_size_charts` links them, one chart per (style, audience), with composite FKs enforcing audience and product-type agreement. This **supersedes the `size_charts.style_id` design** in the earlier SCHEMA.md proposal. Any style can be renamed, added, archived or re-linked without touching charts.
- **Size constraint = linked chart's available sizes**, small to large, nothing else. No link, archived style/chart, or no available sizes → nothing offered, with a stated reason in the UI (never a silent fallback to adult sizes). Implemented twice on purpose: SQL `offered_sizes()` (for server-side validation when orders land in Phase 4) and `src/catalog/sizes.ts` (for forms).
- **Seeded vs. not seeded.** Seeded from your message: the T-shirt type, the five style names, adult/kids chart records, adult sizes XS–3XL. **Not seeded:** any measurement value (all null, flagged placeholder, shown as "Placeholder" and with a warning banner), any style↔chart link, any colour, any kids size. You must enter these in the app. Changing the seed names later is done in the UI.
- **Placeholder rule:** blank cell = placeholder (`value null, is_placeholder true`); entering a value makes it real. DB check forbids a "real" row without a value.
- **No deletes.** No DELETE grant/policy; sizes use `is_available`, styles/colours/charts/points use `archived_at`, colour availability uses `is_available`. All writes audited.
- **Staff cannot write** (RLS). RLS-filtered updates affect zero rows without an error, so the client treats "0 rows updated" as a permission failure.
- Client fetches the whole catalog in one go (tiny dataset) and derives views locally; revisit if it ever grows.
- Product-type rename/archive UI and style rename/reorder UI are not built (add and archive of styles/colours/charts only).

Verification (2026-12-12): `npm run typecheck`, `npm run lint`, `npm test` (16 files, 130 tests, including 19 new DB/RLS tests on PGlite, 10 size-constraint unit tests and 8 page tests) and `npm run build` all exit 0. Bundle is ~196 kB gzip (Vite still warns >500 kB raw).
Real-stack verification (2026-12-12, local Supabase CLI 3.6.0): `supabase db reset` applied all four migrations; `npm run test:e2e` still 41/41; new `npm run test:e2e:catalog` (`integration/catalog-e2e.mjs`) 12/12 via real Auth + PostgREST: staff read-only, anon blocked, no delete for admin, link audited, kids chart rejected in the adult slot, `offered_sizes` RPC, all 21 seeded measurements null/placeholder.
**Not verified:** browser/mobile visual check of the new pages. Playwright's Chromium cannot start in this WSL distro (missing libnspr4/libnss3/libatk; needs `sudo npx playwright install-deps chrome`).

## Phase 1 — Auth, roles, audit (2026-12-12)

Built: migrations (profiles, app_settings, audit_log, RLS, helpers, guards, admin RPCs), four Edge Functions (`username-login`, `request-password-reset`, `admin-create-user`, `admin-update-user`), login / forgot / set-password pages, route guards, Users admin page, role-aware nav, sign out. Setup steps in [SETUP.md](SETUP.md).

Decisions:
- **User asked for Phase 2; Phase 1 was done first** (user's choice when told Phase 2 depends on profiles, RLS helpers, audit and login).
- **Auth email = recovery email; username is an alias** resolved server-side. The browser never receives an email. Login errors are one generic 401, and an unknown user still triggers a dummy sign-in to narrow the timing gap (best effort, not a guarantee).
- **Users are invited, never given a password by an admin.** Signups are disabled; `inviteUserByEmail` lets the user set their own password. Password rules: 10–72 characters.
- **Writes to roles/activation go through service-role-only SQL RPCs**, called by Edge Functions after they verify the caller's JWT and admin profile. The RPC re-checks the actor and records them for the audit trail (`app.actor_id`). Clients get column-level `UPDATE (display_name)` only, so self-promotion fails even if a policy were loosened (mutation-tested).
- **`current_role()` renamed `current_app_role()`** (reserved SQL word). `audit_log.row_id` is `text`.
- **Usernames are immutable** for now (no rename UI).
- **Handlers use dependency injection** (`supabase/functions/_shared/handlers.ts`) so they are unit-tested and type-checked in Node; `index.ts` and `wire.ts` are thin Deno wiring and are the only unexecuted code.
- **Deviation from PLAN: no pgTAP.** Docker is not reachable from this WSL distro, so the migrations are tested with PGlite (Postgres in WASM) in `db-tests/`, against a hand-written stub of Supabase's `auth` schema and roles (`db-tests/auth-stub.sql`). Same SQL, same RLS engine, but not Supabase itself.
- New deps: react-hook-form, zod, @hookform/resolvers, @tanstack/react-query (used now); @electric-sql/pglite (dev).
- Bundle is ~190 kB gzip in one chunk (Vite warns above 500 kB raw). Code splitting deferred.

Verified 2026-12-12: `npm run typecheck`, `npm run lint`, `npm test` (12 files, 85 tests: 18 DB/RLS on PGlite, 19 Edge Function handler/validation, the rest UI), `npm run build` — all exit 0. A deliberate weakening of the column grant made the self-promotion test fail, as it should. No service-role string in `dist/`.

### Phase 1 verification against a real local Supabase (2026-12-12, CLI 3.6.0 + Docker)
- `supabase db reset` applied both migrations cleanly on real Supabase Postgres 17.
- `npm run test:e2e` (`integration/local-e2e.mjs`): **41 of 41 passed** against the real local Auth, PostgREST, Postgres and Mailpit, with the real handler code served from Node. Covered: login (wrong/unknown/correct, no email leak), invite email delivered and its link yields a session redirecting to `SITE_URL/reset-password`, invitee sets own password (Auth rejects <10 chars), staff blocked from admin functions and from self-promotion/audit/settings via PostgREST, anon blocked from profiles and service-only RPCs, deactivation (login refused; still-valid JWT reads nothing), last-admin guard, password reset (identical response for known/email/unknown, email only for real accounts), audit attribution and append-only. This confirmed that `inviteUserByEmail` works with signups disabled.
- **Bug found and fixed by this run:** the Edge Functions did not boot on Deno because `handlers.ts` imported the bare specifier `@supabase/supabase-js`. Added `supabase/functions/deno.json` import map. Node tests could never have caught this.

### Follow-up changes (2026-12-12)
- **Verified recovery email:** migration `20261212000300` makes `resolve_account_email` require `auth.users.email_confirmed_at`, so reset emails go only to addresses that accepted an invite. Covered by a DB test and an e2e check.
- **Remember me:** custom Supabase storage adapter (`src/lib/authStorage.ts`): unticked (default) = `sessionStorage`, ticked = `localStorage`. Default is unticked so shared devices don't keep sessions; flip the default if staff mostly use personal phones.
- README now has setup, env vars, the username-to-Auth mapping and first-admin bootstrap.

### Still not verified
- **Deno runtime boot.** After the import-map fix the Edge runtime container still cannot start any function here: it fails downloading `@supabase/supabase-js` from npm with `UnknownIssuer` (Zscaler TLS inspection; the CLI does not forward `DENO_CERT`, and adding the CA to the container's system store had no effect). So `index.ts`, `wire.ts` and the import map's resolution on Deno are unexecuted. Verify on a network without inspection or after deploying.
- `supabase-js`'s `setSession` and the React login flow in a real browser; mobile/tablet visual check.
- Hosted-project settings (signups off, redirect URLs, SMTP): local config only.
- Rate limiting relies on Supabase Auth's built-ins; no CAPTCHA.

## Phase 0 — Foundation (2026-12-11)

Built: Vite + React + TypeScript (strict) scaffold, app shell (skip link, labelled nav, responsive: menu toggle on phones, sidebar from 48rem), placeholder routes labelled with their build phase, reusable Loading/Empty/Error views, design tokens, money helpers, env reader, lazy Supabase client, Vercel SPA config, `supabase init`.
Not built: auth, database schema, any business feature. Placeholder pages say so.

Decisions:
- **Defaults adopted for the open questions** (user said "use the defaults"): Completed = dispatched and, for COD, collection collected/remitted; one garment per order item with at most one sticker; staff cannot see vendors, costs or margins; staff have their own real emails (recovery email required). Plan §8 defaults unchanged.
- **ESLint pinned to v9**: `eslint-plugin-jsx-a11y` (needed for accessibility linting) does not yet support ESLint 10 and npm refused the install without `--force`. Revisit when the plugin supports 10.
- **Single `tsconfig.json`** (noEmit; Vite does the bundling) instead of project references. `npm run build` = typecheck then `vite build`.
- **Strictness**: `strict`, `noUncheckedIndexedAccess`, unused locals/params errors.
- **Contrast is tested**: `src/styles/tokens.test.ts` asserts AA (4.5:1 text, 3:1 focus ring) for every token pair, so palette edits can't silently regress.
- **Money helpers use string math** (`parseToMinor`) and reject non-integer minor amounts; no floats are stored or accepted.
- **Supabase client is lazy** and reads only `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`. The only mention of "service-role" in `src`/`dist` is a warning comment in `src/lib/env.ts`; no key or code path uses one (grepped). `.env*` ignored except `.env.example`.
- **Supabase CLI via `npx supabase`**, not a dependency. `supabase init` generated `config.jsonc` (this CLI version's format); I did not enable its experimental stack.
- **Libraries deferred until used**: TanStack Query, React Hook Form and Zod are planned but not installed yet, to avoid dead dependencies.
- `README.md` has an uncommitted CRLF-only change that predates this work; left untouched.

Verified on 2026-12-11: `npm run typecheck`, `npm run lint`, `npm test` (5 files, 23 tests), `npm run build` all exit 0.
Not verified: visual check at 375/768/1280 px in a real browser; the Vercel deploy.

## Planning (2026-12-11)
See PLAN.md/SCHEMA.md. Greenfield repo; design proposed, nothing applied.

## UI theme restyle (2026-12-13)

**Decision.** Restyled the whole admin to a neutral, compact theme modelled on the reference dashboard the owner pointed at: page `#f9f9f9`, white bordered surfaces with hairline dividers, ink (`#161618`) primary buttons, 6px controls / 8px cards, a 270px sidebar with a grouped nav, active-pill item and account card, and a white rounded content panel with a sticky 64px header and breadcrumb. Geist Variable (OFL, `@fontsource-variable/geist`) is the body font. Only tokens and patterns were reproduced: no images, no fake data, none of the reference site's assets or heading font. The reference's global search pill is not included because there is nothing to search yet.

**Compactness.** Base text 14px, 36px controls (44px on touch screens via `pointer: coarse`), 40px table rows, hairline row dividers.

**Forms and tabs.** Tabs are now a segmented control (grey track, white active pill, horizontal scroll on phones) with the same markup as before (`ul.tabs > li > button[aria-pressed]`), so every screen got it without logic changes. Inputs get an ink focus ring. The order form's Save/Discard bar is sticky at the bottom so it stays reachable on long forms. Tables keep the card-list layout on phones.

**Contrast.** Muted text, danger text and focus colours were re-checked by `tokens.test.ts` (WCAG AA pairs).

**Not verified.** No browser is available in this WSL (Chromium cannot start), so the look was not checked visually or at phone widths; only typecheck, lint, build and the jsdom tests were run. Please eyeball the screens and report anything off.

## Cleaner screens: info popovers and form order (2026-12-13)

**Decision.** Static explanatory text moved off the pages into small "i" popovers (`src/components/InfoTip.tsx`; click or keyboard to open, Esc or outside click to close, kept inside the viewport; content stays in the DOM, hidden, so a field can reference it with `aria-describedby`). `Field` and the order form's `Select` take a `hint` that now renders as an icon beside the label instead of a line under it (that line used to push inputs out of line). Warnings, validation errors, stock status and empty states stay visible on purpose.

**Form order.** Order form is now: Order details (customer name, contact, delivery address, ordered date, payment type, tracking, note) → Items (each: Garment, Print, Packing, Design, Price) → Extra packing for this order → Courier → Totals. Garment fields run product → product type → size → colour → GSM → fabric → importer → category. Inventory receipt: quantity → cost → supplier → date → note. Reference data add-forms put the tick boxes in one row under the inputs.

**Checked in a real browser.** Windows Chrome headless, driven over the DevTools protocol from WSL, at 1280 and 390 px: order form, inventory (levels, receive, popover open), reference data, price list, orders list, users. Found and fixed: the Menu button showing on desktop, underlined link-buttons, misaligned add-forms. Not yet viewed: order detail with data, Catalog/Size charts, Suppliers/Dashboard placeholders.

## Sidebar toggle, icons, coloured actions, motion (2026-12-13)

**Decision.** The header has a sidebar toggle (one button, `aria-label="Menu"`, `aria-expanded`): on desktop it collapses/expands the sidebar, on phones it opens a drawer over the page with a backdrop. The nav is grouped (Workspace, Setup, Older screens, Admin) with icons from `lucide-react` (MIT, tree-shaken); no new pages were invented for menu items that have no screen. Repeated lines (packing, extra packing, composition) are now a bordered row: select, quantity, and an icon-only remove button (accessible name unchanged, e.g. "Remove packing 1") so nothing wraps off screen; "Add …" actions are dashed blue buttons with a plus icon. Row actions carry colour and icon: Edit (blue), Deactivate (red), Reactivate and Receive (green), Adjust (blue); stock badges Short (red) and Low (amber). Motion follows the reference: page content rises in on route change, drawer slides in, buttons lift on hover and press down on click, inputs animate their focus ring; all disabled under `prefers-reduced-motion`.

**Layout fixes found in the browser.** `.stack`/`.card` grids now use `minmax(0, 1fr)` so wide content (size-chart tables) no longer stretches the whole page on phones; Sign out becomes icon-only on phones; order filters are two columns on tablets/phones and four on desktop; order detail fields flow in a responsive grid and the history list clamps long field lists.

**Checked in Chrome (Windows, headless over CDP) at 1280 and 390 px:** dashboard/suppliers placeholders, catalog, size charts, order form, a real order's detail page and list, drawer open and closed, desktop collapse. Horizontal overflow was measured per page at 390 px: none outside scroll containers (tables, tabs). A sample order (ORD-000001, manual prices, "Sample data for UI check") now exists in the local dev database only.

## Sidebar toggle in the sidebar, fewer screens, reference-style tables, drag to order (2026-12-13)

**Removed.** The older Catalog and Size charts screens and the Suppliers placeholder are gone from the menu and routes (their code and tests deleted). Reference data now covers products, product types, sizes, colours, fabrics and suppliers; the database tables the older screens used are untouched, so legacy orders still open. Menu is now Workspace (Dashboard, Orders, Inventory), Setup (Price list, Reference data), Admin (Users).

**Menu toggle.** Lives in the sidebar header, like the reference. On desktop it collapses the sidebar to an icon rail (labels stay available to screen readers and as tooltips); on phones the sidebar is a drawer opened from a hamburger in the page header.

**Tables.** One look everywhere: a card with a header strip (count, search where the list can be long), the table at full width, and a footer "Showing n of m" with Previous / 1 / 2 / Next (Orders uses the same footer with its server-side paging). Rows get the reference hover: an ink bar slides in on the left. On phones tables still become card lists. `src/components/TableCard.tsx` holds the shared pieces.

**Drag to order.** The "Order" number column and field are gone from every reference-data list. Rows have a grip handle and are arranged by dragging (pointer, touch or keyboard: Tab to the handle, Space, arrow keys, Space) using `@dnd-kit` (MIT). A drop rewrites `sort_order` as 1..n for the list in one batch; new entries go to the end. Dragging is off while a search filter is active, and a list is paged at 50 rows (drag works within a page). Orders, price list and pickers already sorted by `sort_order`, so they follow the new order automatically.

**Verified in Chrome:** dragging "ziplock bag" to the top of Packing items persisted (order after: ziplock bag, courier bag, cloth tag, tag code). Rail, tables and footers checked at 1280 px.

## Upgrade 3: purchasing and receiving

- **A purchase order never changes stock.** It is a plan. Placing it only makes the quantities show as *inbound* (Inventory → Availability). Stock goes up only when goods are recorded as received.
- **Receipts are immutable and idempotent.** `receive_goods` writes append-only ledger movements (with supplier and cost) and takes a client key, so a double click or a retry cannot receive twice. It refuses more than is outstanding. Partial receipts are normal: the PO moves ordered → partly received → received.
- **Who:** admins create, place, cancel and close POs and keep supplier items. Staff and admins can receive goods. All writes go through SECURITY DEFINER functions; the tables have no client write policies.
- **Cancel vs close short:** a PO with nothing received can be cancelled (reason required). Once something arrived, it can only be closed short (reason required), which stops the rest counting as inbound. Mistakes in stock are fixed with a stock adjustment, never by editing a receipt.
- **Purchasable items:** blank garments, print transfers (by design and print size) and packing items. Lines use the same stock key as the ledger, so receipts land on the right stock line.
- **Supplier items** remember a supplier's own code and last agreed cost per item. They fill in on a new PO line but are copied (snapshot) onto the line, so later changes never rewrite old orders.
- **Money:** integer minor units; currency is snapshotted on the PO.
- **Not done yet:** payment to suppliers, supplier invoices, landed cost, returns to supplier.

## Upgrade 4a: payment and delivery tracks, COD reconciliation

- **Tracks are separate from the order status.** The existing status (new → in progress → ready → dispatched → completed/cancelled) is unchanged. Two new tracks sit beside it. Production (operator, QC, rework) is a later increment; returns are 4b.
- **Payment track.** Bank transfer: *awaiting verification → paid*. COD: *cash expected → courier has the cash → cash received*. Clients cannot write the track columns; only the server functions and triggers do.
- **A bank transfer must be verified before dispatch.** Verifying needs a bank reference or slip number so it can be traced. Staff and admins can verify; only an admin can undo a mistaken verification (reason required, audited), and not after dispatch. COD orders need no verification.
- **COD reconciliation.** "Collected" (courier has the cash) is still marked on the order, as before. When the courier actually pays you, an admin records a *remittance*: pick the collected orders, enter the reference, date and the amount that really arrived. If it differs from the order totals (courier fee, short payment) a note is required and the difference is stored. Remittances are immutable and idempotent (a double click records once); a mistake is fixed by a new explained entry.
- **Delivery track.** Dispatch puts an order in transit. Staff mark it delivered, or failed (reason required, can be retried). Completing an order that is still in transit marks it delivered. A COD order's cash can be marked collected whether or not delivery was recorded (not enforced, to avoid blocking real life).
- **Finished orders.** A completed order is still read-only, except that payment/delivery bookkeeping (e.g. remitting COD after completion) may change those columns only. Totals and prices are never recomputed by it.
- **Existing orders** were backfilled: paid → paid, COD collected → collected, dispatched → in transit, completed → delivered.
- **Not done yet:** refunds, courier fee as its own figure, per-parcel shipments (one tracking number per order), returns.

## Upgrade 4b: returns, inspection and refunds

- **A return is opened from a sent order** (dispatched or completed), for chosen items. Two kinds: a customer sending something back, and a failed delivery coming back (the delivery must be marked failed first). A piece can be in only one live return; cancelling a return that has not arrived frees its items.
- **Every piece is inspected when the parcel arrives**, in one step, and gets a disposition: *back on the shelf*, *scrap* or *hold*. Scrap and hold need a note. The whole inspection succeeds or nothing changes.
- **Only unprinted pieces go back on the shelf.** A printed piece is no longer a blank garment, so it can only be held or scrapped. Restock writes a +1 adjustment in the append-only stock ledger, linked to the return line, so it happens exactly once and shows in history.
- **Hold.** Held pieces show as *on hold* in Inventory → Availability and are never counted as available. Someone decides later: restock (if unprinted) or scrap, with a note.
- **Scrap** records the decision only. The garment was already counted as used when the order was placed, so stock does not change.
- **Refunds** are admin-only, immutable and idempotent. They need a bank reference, cannot exceed the order total across all refunds, and are refused when no money has been received yet. A refund does not change the order's payment status; it is a separate record.
- **Not done yet:** automatic refund suggestions, partial-quantity lines (each item is one piece), return shipping costs, restocking printed pieces as finished goods, COD remittance adjustments for returned orders.

## Upgrade 5: production (press queue, QC, rework, scrap)

- **Opt-in.** An administrator turns "production tracking" on (Production page). While it is off nothing changes: items are ticked Done by hand and stock is consumed as before. Turning it on only affects orders moved to In progress afterwards; orders already In progress keep the old way. Nothing is migrated or deleted.
- **Queue.** Moving an order to In progress queues one job per open item (items added later are queued too). Staff and admins run the queue.
- **Press consumes stock.** Starting a piece records the operator and consumes that item's garment, transfer and packing from stock (product-based lines). Before this, those reservations were only consumed at dispatch. Per-order inputs (e.g. the courier bag) and legacy lines still consume as before. Editing an order never reserves the same materials twice.
- **QC.** After pressing, QC passes the piece (the item becomes Done by itself), sends it to rework (press again, **no new materials**), or scraps it. Rework and scrap need a note. A passed piece can be sent back before the order is Ready.
- **Scrap.** The materials already used are lost. A replacement attempt is queued and its materials are reserved again, so availability drops; shortages are allowed and warned about, as everywhere else.
- **One source of truth.** An item with a live job cannot be ticked Done or reopened by hand (the server refuses, with a clear message). Cancelling the item cancels its job.
- **History.** Every step is stored append-only (who, when, which operator, note).
- **Not done yet:** timing and throughput reports, operator performance, per-station capacity, splitting one item across several presses, and tracking printed-piece stock (finished goods).

## Sidebar regrouping and CI

- **Sidebar** is now grouped by job, in working order: Overview (Dashboard), Products (Products, Price list), Purchasing, Stock (Inventory), Production, Orders (Orders, Returns, COD cash, Customers), Settings (Reference data, Users, Settings). No screens were added, removed or renamed and no URLs changed. Admin-only links are hidden from staff, and a group with no visible link is not shown. The header breadcrumb now shows the current page's group.
- **CI** (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main`: install, lint, typecheck, tests (this includes the database tests, which run in-process with PGlite), and build. It is read-only, uses no secrets, and never touches Supabase or Vercel. The real-stack end-to-end scripts need Docker and a local Supabase, so they are not run in CI. To make it a gate, enable branch protection on `main` and require the `checks` job (a GitHub setting, not something the repository can switch on by itself).

## Customer merge

- **Why.** The same person can become two customers (a new mobile number, a typo, a number written two ways). An admin merges the duplicate (the *source*) into the customer to keep. Customers are never deleted.
- **What a merge does.** The source is deactivated and marked "merged into" the kept customer. Its mobile number becomes an *alias* of the kept customer, so a later order with that number finds the kept customer instead of creating another. The kept customer's blank email and address are filled from the source; nothing is overwritten. A permanent record keeps every detail the source had (including notes) and the reason.
- **Orders are not rewritten.** Closed orders are read-only and keep their own name and phone as typed at the time. The kept customer's order list simply includes the orders of everyone merged into it. History is never changed.
- **Guards.** A merged number cannot be added as a new customer or taken by another customer; a merged customer cannot be reactivated. Merging yourself, merging twice, merging into a deactivated or merged customer, or merging without a reason is refused. A double click merges once. Chains work (merging the kept customer onward carries its aliases).
- **Finding duplicates.** The *Possible duplicates* tab lists active customers who share a name (ignoring case and spacing). Admins can also merge any customer from its row, choosing who to keep.
- **Who.** Admins merge; staff can see the duplicates but not merge.
- **Not done yet:** un-merge, matching on similar (not identical) names or addresses, merging more than two at once.

## Unused picture files cleanup

- **What counts as unused.** A file in the private `product-images` bucket that no `product_images` record (live *or* archived) points at, and that is more than a day old, so an upload still in progress is never caught. Archived records keep their files because they are history.
- **Looks first, deletes only on a click.** Two admin-only functions, `list_orphan_images()` and `confirm_orphan_images(paths)`, only read. They never change data.
- **Deleting goes through the Storage API**, not SQL: deleting `storage.objects` rows in SQL would leave the real file behind. The app first asks the server to re-check the chosen files (so one attached in the meantime is skipped), then removes only those. At most 500 at a time.
- **Where.** Settings, admin only, a manual "Look for unused files" button (no automatic scan, no scheduled deletion).
- **Not done yet:** a scheduled sweep, file sizes in the list, previewing a file before removing it.

## Price history

- **What.** A *History* tab on the Price list (admins only) shows who changed which t-shirt, print or packing price, when, and from what to what. It reads the existing audit log, so there is **no migration** and nothing new to deploy on the database.
- **Orders are unaffected.** Saved orders keep the price they were made at; the history only explains how the price list changed over time.
- **Limits.** Last 200 changes. Renaming a packing item is not shown (the price did not change). There is no required "reason" field yet.
- **Not done (needs a decision from the owner):** separate price lists per sales channel or per date range, and a required reason on each price change. These change how orders are priced, so they were left out rather than guessed.

## Supplier payments

- **What.** Admins record payments against a placed purchase order (cash, bank transfer or other, with a reference). Each order shows *paid*, *owed for goods received* and *prepaid*.
- **Owed means received.** Owed = value of goods actually received (received quantity x the order cost) minus payments. Money paid before the goods arrive is shown as *prepaid*, not owed.
- **Safe by design.** Payments are immutable and idempotent (client key). A wrong payment is corrected with a reversal that needs a reason; a payment can be reversed once and a reversal cannot be reversed. A payment can never take the total paid above the order total, and draft or cancelled orders cannot be paid.
- **Cancelling.** An order with money paid cannot be cancelled until the payment is reversed (`cancel_purchase_order` was replaced to check this). Closing short is unaffected.
- **Admin only.** Staff cannot see payments or balances (RLS on the table; the balance view returns nothing to non-admins).
- **Not done yet:** supplier invoices (matching an invoice number and amount to receipts), a per-supplier total across orders, paying several orders in one go, and refunds from a supplier.

## Reference data: Category → Type → Audience → Size → Colour

- **Why.** The screen followed the original brief's words, where "product" meant t-shirt and "categories" meant unisex/men/women. That clashed with how the owner thinks (Category = T-shirt, Type = Oversize, Audience = Unisex) and the Categories tab came first although it matters least.
- **Renamed (labels only, no database change).** Product → **Category**, Product type → **Type**, Categories → **Audiences**. The order form, price list, inventory pickers, measurements grid and messages use the same words.
- **Reordered.** Reference data now opens on one **Catalogue** tab: Categories, Types, Audiences, Sizes, Colours, Measurement types and Measurements. Fabric, Printing, Suppliers, Packing and Courier follow. The older order line asks Category, Type, Audience (optional), Size, Colour.
- **Audience stays a label.** Prices and sizes are the same for every audience. General apparel practice: unisex is cut from men's measurements, women's cuts run narrower, so only the *measurements* (not the size names or prices) might later differ per audience. If that is needed, measurements should be keyed by type + audience; not done because it changes the data model and no such data exists.
- **Not changed:** table and column names (a UI rename only), and the designed products' fixed audience list (kids/women/men/unisex), which is still separate from the Audiences list. Merging the two needs a migration.

## Order form offers only what the price list has

- **What.** On the older garment line, once a Type is chosen, Size, Colour, GSM and Fabric list only values that have a live t-shirt price for that type. Each list is narrowed by the other choices already made, never by its own, so a choice can always be changed.
- **Escape hatch.** "Show all options" lists everything again; an unpriced combination still works with a manual price and a reason, as before. A type with no prices at all offers everything and shows no note.
- **Why.** The price list is already where a combination is declared as sold, so no separate "colours per type" list is needed (it would duplicate the price list and drift). Nothing in the database or the pricing rules changed; the server still prices and validates every order.
- **Not covered:** the Inventory receipt picker and product-based (designed) order lines, which choose colour and size from their own lists.

## Reference data: Fabric tab clearer

- **Problem.** The sub-tabs were GSM, Materials, Fabrics, Fabric importers and Fabric composition: "Materials" and "Fabrics" sounded alike, composition was last although it needs both, the Fabrics help said "set its composition below" when it is a separate tab, and "GSM" was unexplained.
- **Now (labels and order only):** **Fibres** → **Fabrics** → **Composition** → **GSM (weight)** → **Importers**. The flow is: add the fibres, add a fabric, say what the fabric is made of, then the weights and where it comes from. The composition editor says "Fibre 1 / Add fibre" instead of "Material".
- **Unchanged:** table and column names, and the "Fabric" group name. The order form still says "Fabric importer".

## Reference data: Printing, Packing, Courier and Suppliers wording

- **Courier.** "Lanes" became **Shipping methods** (domestic, air) and "Delivery categories" became **Delivery areas** (Colombo 1-15, suburbs, outstation), because "lane" is jargon and "category" now means the garment category. The order form, courier rate table and messages use the same words. The list reads Courier partners, Shipping methods, Delivery areas, Courier rates, which is the order to fill them in.
- **Suppliers.** The "Products" tick became **Blank garments**, so it no longer clashes with the Products page. The help says Inventory uses the ticks to suggest suppliers.
- **Top tabs.** Suppliers moved to the end: Catalogue, Fabric, Printing, Packing, Courier, Suppliers. Packing and Suppliers hold one list each, so they show no sub-tabs.
- **Printing and Packing.** Help text rewritten (where a print goes; shorter packing note). Order of Print types, Print sizes, Print locations was already right.
- **Unchanged:** table and column names; the server's own error messages.

## Inventory shows product-order stock use

- **Problem.** The Stock levels tab read the older `stock_levels` view, which only counts older custom-garment order lines. Product orders are counted through reservations (reserved when the order is created, used when it is dispatched), so Stock levels showed old numbers (Black M 20 after an order took one) and History listed only deliveries and adjustments. The dashboard's low-stock list and the order form's in-stock hint use the same data and were wrong the same way.
- **Now.** On hand, Used by orders and a new Reserved column come from the availability view, which already accounts for reservations. History also lists every use of stock by a dispatched order ("Used by order", the order number, the quantity).
- **Not changed.** No database change, and Availability still has the print-transfer lines and the form to receive transfers. Extra packing still comes off stock when the order is created; shirts, transfers and per-item packing come off at dispatch.

## Print transfers on Stock levels

- **Why.** Print transfers (the ready-to-press print for one design at one size) are what product orders use up, but they were only visible on the Availability tab, so Stock levels looked as if print stock never moved. The older "Print work" line (by print type and size) is only used by the older custom-garment order lines.
- **Now.** Stock levels has a **Print transfers** button next to Blank garments, Print work and Packing items: a read-only list with On hand, Reserved and Available. Adding transfers stays on the Availability tab ("Receive print transfers") or a purchase order.
- **Data fix (local test data only).** Print work DTF A4 (50 received by mistake during the walkthrough) was adjusted by -50 with the reason "Entered by mistake: product orders use print transfers".

## Order lines the way the shop works: blank shirt + a list of prints

Migration `20261220000100_multi_print_lines.sql`.

- **How the shop works.** Blank shirts are kept in stock by type, colour, GSM, fabric and size. Prints are ordered from print suppliers per artwork and print size ("Artwork 1: 2 x A3, 1 x A2"). When a customer orders, staff note the shirt (type, colour, GSM, size) and any number of prints, each = **artwork + print size + place on the shirt**. Then the prints are heat-pressed and the order is sent. Nothing is made in advance.
- **Order line.** One garment plus `prints` (a list on the line, like `packing`). Each print is priced from the Price list by the artwork's print technique and the print size; the price each had is saved with the line. If a print has no price, one manual price with a reason covers the print part. A place can hold one print. A plain shirt has an empty list. The old single print type / size / location columns are filled in by the pricing trigger (type of the first print) and are no longer written by the app.
- **Stock.** Everything an order uses is held when it is saved and used up when it is dispatched: 1 blank shirt per line, 1 print per print on it (counted per artwork + print size), the line's packing, and the order's extra packing (courier bag). Cancelling gives it all back. `stock_levels` is now only receipts and adjustments, so nothing is counted twice. Stock may go short; the order form warns but never blocks.
- **Removed as unwanted.** "Print work" stock (counted by print type and size, a second way to count prints), pre-made products (sellable products, variants and SKUs), recipes and the product-based order line, and the Products page. The page is now **Artworks**: the pictures you give the print suppliers, each with its print technique. The `recipe_line_id` column stays on `stock_reservations` (always empty) because the production step copies it; it can be dropped later.
- **Where prints are bought.** Purchase orders and Availability ("Receive prints") already count prints per artwork and print size; only the wording changed (Prints, Artwork).
- **Not changed.** Prices, courier, margin, payment, delivery, returns and production keep working as before.

## Production removed, supplier costs remembered, returned printed shirts kept as ready-made

Migrations `20261220000200` to `20261220000500`.

- **Production page removed.** The press queue, QC, rework and scrap steps were never switched on and the shop presses and sends in one go. Tables `production_jobs` / `production_events`, the setting `production_tracking` and the reservation links to them are dropped. Order and item statuses are unchanged.
- **Supplier items tab removed.** Placing a purchase order now remembers each line's supplier code and cost for that supplier (`place_purchase_order` upserts `supplier_items`), so the next order starts from the last price. There is nothing to maintain by hand.
- **Returns: printed pieces.** A returned shirt that is **unprinted** goes back on the shelf as a blank. A **printed** shirt can never go back as a blank (the print cannot be taken off). If it is in good condition it is **kept as a ready-made piece** (disposition `resell`; also available when resolving a held piece); otherwise it is **scrapped** with a reason. Ready-made stock is counted in `finished_movements` per garment + exact prints (key `finished:...`) and appears in Availability ("Ready-made pieces"). An order line can tick "Use a ready-made piece": it then holds that piece instead of a blank shirt and new prints. Writing off a ready-made piece is an admin adjustment with a reason (`adjust_ready_made`).

## One picture per artwork, shrunk before upload

Migration `20261220000600_one_picture.sql`.

- **One picture.** An artwork is the file given to the print supplier, so it has one picture (was up to 12 with types, cover and ordering). The picture panel is now: choose a picture, or remove it to add another. The database refuses a second live picture. The old cover and reorder functions stay but are unused.
- **Compression.** The browser shrinks a picture before upload (`src/products/compress.ts`): longest side 1600 px, WebP at 80%, transparency kept. The original is used when it is already smaller or cannot be decoded; the usual type and size checks still run on what is uploaded.

## Orders go straight from New to Ready

Migration `20261220000700_order_new_to_ready.sql`.

- **Why.** "Mark as In progress" was an extra click that did nothing (no stock, payment or price effect), and staff could not tell what it meant.
- **Now.** New -> Ready once every item is Done; Ready -> New to change items again. The Move this order on panel says what the next step is. The In progress status and its moves stay valid in the database, so orders already in that state can carry on, but the screen no longer offers it.

## Dashboard redesigned around sales, fast movers and unfinished work

Migration `20261221000100_dashboard_report.sql` (`dashboard_report(from, to, months)`, SECURITY INVOKER).

- **What it shows.** Orders not completed (oldest first; hidden when none), then Sales for a chosen period (this month, last month, last 30 days, this year) with sales, estimated profit, items sold and orders against the period just before, a 12-month bar chart, and fast movers (artworks, colours, sizes, garments, print places). Then low stock for blank garments, packing items and prints. The recent-orders list and the orders-by-status cards are gone.
- **Counting rules.** An order counts in the month of its order date unless cancelled. Sales = order total without the courier charge (passed on, not earned) minus recorded refunds. Items = non-cancelled lines.
- **Profit is an estimate.** Cost = what the stock an order holds or used cost, at the average price paid on receipts (blank garments, print transfers, packing). Stock received without a cost counts as 0 and the card says how many units were not costed. Courier cost is not recorded, so it is left out of both sides.
- **Staff do not see profit.** The function returns null profit unless the caller is an admin, matching the rule that staff do not see costs.
- **Low prints.** Print transfers have no alert screen yet. A line is *short* when orders hold more than is in stock, and *low* when nothing is spare (or at/below an alert, if one exists for that key). `/inventory?kind=print` opens the prints list.

## Packing items in sizes

Migration `20261221000200_packing_variations.sql`.

- **Each size is its own packing item.** Zip lock bags 10 x 14 and 12 x 16 (or small/large courier bags) are separate rows, so each keeps its own price, stock, low-stock alert, supplier cost and order snapshot. Nothing in stock, orders, purchasing or pricing had to change.
- **Two fields describe it.** `group_name` (the item, "Zip lock bag") and `variant` (the size, "10 x 14", optional). The database builds `name` as "Zip lock bag · 10 x 14" (or just the item when there is no size), so every screen that already shows a packing name shows the full one, and a list sorted by name keeps the sizes together.
- **Old items** became their own group with no size. Editing one to add a size renames it; past orders keep the name they were saved with.
- **Same size twice is refused** (the name is unique, case-insensitive, including deactivated items).
- **Renaming an item** (for example Zip lock bag to Zipper bag) is done on each size, since each row carries its own item name.

## Several contact numbers per customer

Migration `20261221000300_customer_phones.sql`.

- **One main number, any number of others.** `customers.phone` stays the main number (it is what recognises a returning customer, and the unique key). Other numbers (a second SIM, WhatsApp, a relative who orders for them) are rows in `customer_aliases`, the table merging already used. A customer can have up to 5 added numbers, each with an optional label.
- **Found by any number.** The order form's returning-customer lookup, the customer search, and the automatic attach when an order is saved all look through the other numbers too, so an order typed with a second number joins the same customer instead of creating a duplicate. The order form also offers the customer's other numbers as one-click choices for the order's contact number.
- **A number belongs to one customer.** It cannot be another live customer's main number or another customer's extra number, and a number that is someone's extra number cannot start a new customer. The message names the owner.
- **Removing.** Numbers added here can be removed (and are then free again). Numbers that came from a merge are history and cannot. Adding and removing are written to the audit log; both go through `add_customer_phone` / `remove_customer_phone` (any active user), so there is no direct table write.
- **Merging** moves the source customer's added numbers to the kept customer, as it already did for merged ones.
- **Not changed.** Each order keeps its own contact number snapshot. The Orders link on a customer still searches by the main number.

## Several contact numbers on an order

Migration `20261221000400_order_contact_numbers.sql`.

- **What it is.** An order keeps its main contact number and up to 4 more (`orders.extra_contact_numbers`, a list of number + optional label), entered on the order form with "Add another number" and shown on the order page. Blank rows are ignored. A number must be valid (7 to 15 digits), not repeated, and not the main number again; the database checks the same.
- **They teach the customer.** When the order is saved, each number is also added to the customer's other numbers (see "Several contact numbers per customer"). A number that already belongs to another customer, or that would pass the limit of 5, is skipped quietly: it stays on the order but does not move to the customer, and the save never fails because of it.
- **Edits follow the order.** Numbers can be changed while the order is open; completed and cancelled orders are locked like every other field. Removing a number from an order does not remove it from the customer.
- **Not changed.** The orders list and search still look at the main contact number only.

## Customer search by number

- The Customers search matches a typed number against the **normalised** number (the last 9 digits), not the text as saved, so `0771234567`, `+94 77 123 4567` and `077 123` all find the same customer however the number was entered. Part of a number works as you type (a leading 0 or the 94 country code is dropped). Text with letters, IDs and very short input stay ordinary searches.
- It looks through the customer's **other numbers** as well, including numbers that came from a merge, so any of a customer's numbers finds them. The list shows the other numbers under the main one.
- The Orders list and its search are unchanged: they still match the order's main contact number.

- **New customer form takes other numbers too.** They are listed on screen (checked for format, repeats and the limit of 5) and saved together with the customer by `create_customer()`: all or nothing. If a number belongs to another customer nothing is saved and the message names the owner; what was typed stays on screen.

## Favicon and browser tab title (migration 20261221000600)

- **Tab title** is a Settings field (`app_settings.tab_title`, 1-60 characters, empty means "use the business name"). **Favicon** is uploaded like the logo, into `favicon/` in the same public `branding` bucket; the path is checked in the database.
- `public_branding()` now returns the icon and title too, so the sign-in page has them. It stays the only function anonymous visitors can run, and returns nothing else. `BrandingHead` (mounted once in `App`) sets `document.title` and the icon link; `index.html` and `public/favicon.svg` are the defaults before anything loads.
- **Both pictures are shrunk in the browser before upload** (`compressImage` with options). Logo: longest side 512 px, WebP 85%. Favicon: centre-cropped square, 64 px, PNG (best browser support). The file type and content are checked on the original, then again on the shrunk file, so the 512 KB limit and the no-SVG rule still hold. If the browser cannot shrink, the original is used when it already fits.
- The logo and favicon share one card and one set of upload/remove hooks.

## Stock levels list only what has had stock

- **Packing items now follow the same rule as garments and prints:** a line appears in Stock levels (and counts for the dashboard's Low stock) once stock has been received for it. Before, every active packing item was listed with 0 on hand. An item with no stock yet is still available in Receive stock and on orders.

## Colours and suppliers can be arranged (migration 20261221000700)

- **Suppliers** already had a `sort_order` column; the Reference data screen just did not offer dragging. **Colours** had none, so the migration adds it and numbers the existing colours A to Z (kept out of the audit log). The order set by dragging is the order colours are offered on orders and in the catalogue.

## Editable final price and order discount (migration 20261225000500)

- **The final price can be typed** on a product and on an order item. It is then kept exactly: changing packing or other parts changes the cost and the margin, not the price. "Make default" goes back to cost plus the default margin.
- **The cost box is locked** when purchase costs are known. It can be typed only when a purchase cost is missing, so that a price can still be saved.
- **A final price below cost is blocked.**
- **Order discount** is an amount or a percentage off items plus extra packing, never off the courier charge. It and the extra packing price are edited directly in the Totals rows.

## One product, many variations (migration 20261225000600)

- **A product is a design**, sold in several colours, sizes, GSMs and fabrics. Prices are rows per product (chosen over one shared price grid per garment type, accepting that a price change is made on each product; "Copy prices from" reduces the typing).
- **Colour never changes the price** and has its own optional picture.
- **A price below the cost** of some choice is warned about on the product and refused on an order.

## Product popup and cart (staff only)

- Clicking a product opens its large 1:1 picture (following the colour) with the choices and price. **Add to cart** collects choices; **Proceed to order** opens `/orders/new?cart=1`.
- The cart is kept **in the browser** (`localStorage`), holds only choices and quantities, and prices are worked out afresh each time. It is emptied only after the order saves. It is not shared between computers.
- **A quantity of 3 becomes three order items**, since each shirt is tracked on its own. A choice the product no longer offers is left out.

## Importing past orders (migration 20261226000100)

- **Admin only, at `/import`.** One Excel sheet, one row per group of identical items. Every row is shown and editable before anything is saved.
- **Each order saves completely or not at all** (`import_orders`). The check runs the same code and rolls it back.
- **There is no old stock**, so each order records its items, prints and packing as bought on the order date and then used.
- **Exact costs, nothing estimated:** the sheet gives the plain item and each print cost per row; a packing cost is written as `Name=cost` or typed once on the screen. The item cost is their sum (order packing shared between the order's items).
- **Products are decided by the system** (migration 20261227000100): one per type, artwork, print size and place. A matching product gets the sold variations; otherwise one is made and named from the artwork and type. The sheet's product name is ignored.
- **The order is created on the date in the sheet**, as well as ordered, completed and delivered on it.
- `imported_orders` remembers each Order ref, so running a file again skips what is already in.
- Completed and delivered dates are set to the order date. Payment, refund and COD dates that the sheet does not have use the order date or the day of import.

## Categories with their own sizes, GSM and fabric (migration 20261226000200)

- **One size list.** A category ticks the sizes it uses (`products.size_ids`); none ticked means every size.
- **GSM and fabric can be switched off per category.** Stock keys, price rows and items keep both columns, filled with a built-in "N/A" entry (`is_none`) that screens choose by themselves and never show. This avoids nullable keys through stock, purchasing and pricing.
- **Size and switch rules are applied by the screens and the import**, not by database constraints, so records saved before a change stay valid and still show what they hold.
- **Import:** GSM and fabric cells are left blank for such a category; a new size on a category that lists its sizes is added to its list.
- **Artworks** are not tied to a category.

## Dashboard sales chart (migration 20261227000200)

- The chart has no tabs of its own: it follows the period buttons, by day for up to 31 days and by month for longer.

## Stock overview for buying (no migration)

Inventory opens on a colour × size grid of blank garments, per category and type, built from `stock_availability`. A cell is what can still be sold (on hand minus reserved), with anything already on a purchase order shown as "coming". Totals add only positive cells, so a shortage in one size never hides stock in another; shortages are counted separately. Links from the dashboard (`?kind=` or `?low=1`) still open Stock levels. Ready-made pieces (printed shirts kept from returns) are listed under the grid with their print, and are never added to the blank counts.

## Courier charge on returns (migration 20261228000100)

Each return holds one amount: what the shop paid the courier for that parcel. An admin enters it on the return. The dashboard takes it off the estimated profit, dated by the order's date, and still does after the order is cancelled. No payment date or reference is kept. Apply the migration before deploying the screens that read the new column.

## Finance page and who pays the courier (migration 20261228000200)

- Paid delivery: the customer pays the courier charge in the order total; it passes through and is neither sales nor cost.
- Free delivery: the order's courier charge is 0 ("Free delivery" tick on the order form). An admin records on the order what the shop paid, in `order_courier_paid`.
- Returned parcel: the shop pays; recorded on the return (`order_returns.courier_cost_minor`).

Finance (admin only) lists every order dated in the period with each amount, so totals can be traced. Profit = sales − refunds − stock cost − courier paid, the same as the dashboard. Other expenses (ads, equipment) are not recorded.
