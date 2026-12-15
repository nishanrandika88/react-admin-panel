# PLAN — T-shirt business admin panel

Status: **planning only. Nothing is implemented.** Companion: [SCHEMA.md](SCHEMA.md).
All example values anywhere in these docs are **placeholders**, not business data.

## 1. Repository inspection

| Item | Finding |
|---|---|
| Commits | 2 (`Initial commit`, `Update README.md`), branch `main` |
| Files | `README.md` only (`# react-admin-panel`) |
| Framework / code / config | None. No `package.json`, no Vite, no TypeScript, no Supabase config, no `.gitignore`, no `.env*`, no `docs/` |
| Working tree | `README.md` shows modified, but the only change is a CRLF line ending (`\r`). Not ours; **left untouched and not committed** |
| Local tooling | Node 24.15, npm 11.12, pnpm, Docker Desktop (WSL), `gh`. **No Supabase CLI** (use `npx supabase` or install), no Vercel CLI |
| Remote | `nishanrandika88/react-admin-panel` |

Conclusion: greenfield. Nothing to preserve or overwrite. `docs/DECISIONS.md` does not exist yet; it is created at the end of the first implementation step.

## 2. Scope

In scope: orders, inventory (blank tees + DTF stickers), suppliers, purchases, size charts, staff access.
Out of scope: garment manufacturing, print production, BOMs, work-in-progress costing, payments gateway, courier API integration, customer-facing storefront.

## 3. Architecture

```
Browser (React + TS + Vite SPA, Vercel static hosting)
   │  supabase-js, anon key only, user JWT
   ▼
Supabase
 ├─ Auth            email+password; username is an alias (see §6)
 ├─ Postgres + RLS  every business table; writes to stock/audit only via
 │                  SECURITY DEFINER functions + triggers
 ├─ Edge Functions  username-login, admin-create-user, admin-update-user
 │                  (only place the service-role key exists, as a function secret)
 └─ Storage         later: private bucket for size-chart images (no required use in v1)
```

- **Frontend**: React 18+, TypeScript strict, Vite, React Router, TanStack Query (server state + loading/error states), React Hook Form + Zod (validation, form state retained on error), plain CSS with design tokens (no heavy UI kit; small, accessible, calm palette). Vitest + Testing Library for UI, Playwright optional later.
- **Backend logic lives in the database** where integrity matters (IDs, totals, stock, audit) so the UI cannot bypass it. The UI calls RPCs for state transitions (`mark_item_done`, `receive_purchase`, `cancel_order`, `adjust_stock`).
- **Migrations** in `supabase/migrations/`, run locally via Supabase CLI + Docker. Generated TS types (`supabase gen types`) committed.
- **Secrets**: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in Vercel/`.env.local` (anon key is public by design; RLS is the guard). Service-role key only in Supabase Edge Function secrets. `.env*` git-ignored; `.env.example` has names only.
- **Money**: `bigint` minor units + `currency_code` snapshot on each order/purchase. Formatting by `Intl.NumberFormat` using the currency's exponent from settings.
- **Time**: `timestamptz` everywhere; display timezone from `app_settings` (placeholder default `Asia/Colombo`).
- **Delete policy**: no DELETE policies exist for any role. Everything is archived (`archived_at`) or cancelled. FKs are `ON DELETE RESTRICT`.

### Simplifications made to your table list

| Table | Decision |
|---|---|
| profiles, customers, orders, order_items, product_styles, size_charts, size_chart_measurements, vendors, inventory_items, purchases, purchase_items, stock_movements, audit_log, app_settings | **All kept.** Each earns its place (see SCHEMA.md) |
| Not added | `couriers` (free-text name + tracking no. on order), `payments` (one payment per order is enough in v1), `sizes` lookup (size label is text on chart rows/inventory), `order_status_history` (audit_log covers it), `categories`, `roles` table (enum on profiles) |
| Added (tiny) | none. Order numbers use one Postgres sequence, not a counter table |

## 4. Key workflows

**Receive stock** — Admin creates a purchase (vendor, lines: inventory item, qty, unit cost) → marks *Ordered* → on arrival presses *Receive* and enters received qty per line → `receive_purchase()` writes `receipt` ledger rows, updates `received_quantity`, sets status `received` when every line is complete.

**Take an order** — Staff picks/creates customer → adds order lines (one garment each: blank item + optional sticker item, price) → enters courier charge, payment type, delivery address → order gets its number; stock is **reserved** per line; UI warns (does not block) if available < 1.

**Make it** — Staff presses, packs, then marks each item **Done** → `mark_item_done()` deducts blank and sticker from on-hand and releases their reservations in one transaction. If on-hand is insufficient, Done is refused with a clear message (fix the receipt/adjustment first).

**Ship** — All active items Done → *Ready* → enter courier + tracking → *Dispatched*. COD orders get `collection_status = pending`.

**Complete** — see rule in §5 (pending your answer to Q2). Sets `completed_at`.

**Cancel** — Order or item soft-cancelled with reason; unfinished reservations released. Already-Done items are *not* auto-restocked (garment was pressed); Admin can post a manual write-off/adjustment.

**Correct a mistake** — Admin can reopen a Done item (posts reversing ledger rows) or completed order. Everything lands in `audit_log`.

## 5. Field ownership and rules

### User-entered vs derived

| Entity | User-entered | Derived (never typed; set by DB) |
|---|---|---|
| orders | customer, delivery address/phone, payment_type, courier_charge_minor, courier name/tracking, notes, status transitions (via actions) | `display_id`, `currency_code` (snapshot), `items_total_minor`, `order_total_minor`, `completed_at`, `cancelled_at`, `created_by`, timestamps |
| order_items | blank inventory item, sticker item, price_minor, placement note, "mark done" action | `line_no`, `done_at`, `done_by`, reserved/deducted state (ledger) |
| purchases | vendor, date, lines, unit cost, notes | `display_id`, `total_minor`, status from receipts |
| inventory_items | sku/name/attributes, reorder level | `on_hand`, `reserved`, `available` (view over ledger) |
| stock_movements | none directly (adjustments go via `adjust_stock(item, delta, reason)`) | everything |
| audit_log | none | everything |

### Rules

- **Order ID**: `ORD-` + zero-padded number from sequence `order_number_seq`, e.g. `ORD-000123` (placeholder). Assigned by BEFORE INSERT trigger, unique, immutable (trigger rejects updates). Sequence gaps are possible on rolled-back inserts and are accepted. Purchases use `PUR-` likewise. No year in the ID, so there is no yearly reset logic.
- **Item No.**: `line_no` int starting at 1 per order, assigned under an order row lock as `max(line_no)+1`; `UNIQUE (order_id, line_no)`. Never renumbered or reused, so a cancelled item leaves a gap. Shown as `#2` or `ORD-000123-2`.
- **Totals** (recomputed by trigger on item insert/update and on order courier/status change, same transaction):
  - `items_total_minor` = Σ `price_minor` of items where status ≠ `cancelled` (your "line total")
  - `order_total_minor` = `items_total_minor` + `courier_charge_minor`
  - CHECKs: all ≥ 0. Financial fields locked once `completed`; Admin reopen required.
- **Payment**: `payment_type` ∈ {`paid`, `cod`}. `collection_status` ∈ {`not_required`, `pending`, `collected`, `remitted`, `failed`}. Constraint: `paid` ⇒ `not_required`; `cod` ⇒ any of the rest (default `pending`). Kept separate from order status.
- **Completed date**: `completed_at` set by the transition RPC when status becomes `completed`, cleared if reopened. Not editable by hand.
- **Stock** (ledger `stock_movements` with `on_hand_delta` and `reserved_delta`; levels are sums):
  | Event | on_hand | reserved |
  |---|---|---|
  | Purchase received | +qty | 0 |
  | Order item created (active order) | 0 | +1 blank, +1 sticker |
  | Item's blank/sticker edited before Done | 0 | release old, reserve new |
  | **Item marked Done** | **−1 each** | **−1 each** |
  | Item or order cancelled before Done | 0 | −1 each |
  | Done reopened by Admin | +1 each | +1 each |
  | Manual adjustment (Admin, reason required) | ±n | 0 |
  - `available = on_hand − reserved` (may be negative = shortage, shown in red).
  - `on_hand` may never go below 0 (enforced in function with row lock on the inventory item).
  - Ledger rows are immutable; corrections are new rows.

## 6. Username login on Supabase Auth

Supabase Auth identifies users by email/phone, not username. Design:

1. `profiles.username` (citext, unique, lowercase `[a-z0-9._-]{3,32}`) is an **alias**. The Auth user's **real email is the recovery email** and is required for every account.
2. Login form sends `{username, password}` to Edge Function `username-login`. The function (service role, server-side only) resolves username → email, calls `signInWithPassword`, and returns the session (or a **single generic error** for unknown user, wrong password, or inactive account). The email is never returned to the browser, so usernames cannot be used to harvest emails. Browser then calls `setSession`.
3. Passwords exist only inside Supabase Auth (bcrypt). We store none and log none. `audit_log` and function logs never include request bodies.
4. **Account creation**: Admin enters username, display name, recovery email, role in the UI → Edge Function `admin-create-user` (verifies caller JWT is an active Admin) uses `auth.admin.inviteUserByEmail`, so the user sets their own password from the emailed link. Admin never sees or types a password.
5. **Recovery**: "Forgot password" takes username *or* email, always answers "if the account exists, an email was sent", and uses Supabase `resetPasswordForEmail` to the recovery email.
6. **Deactivation**: `profiles.is_active = false` plus `auth.admin.updateUserById(ban_duration)`; RLS also rejects inactive users, so a still-valid JWT stops working immediately.
7. **Bootstrap**: first Admin created once via Supabase dashboard + one documented SQL insert into `profiles`. Documented in README setup.
8. Abuse limits: Supabase Auth built-in rate limits plus generic errors; CAPTCHA (Turnstile) is an optional later hardening, not v1.

## 7. RLS: Admin vs Staff

- Roles: enum `app_role` (`admin`, `staff`) on `profiles.role`. Inactive users have no access at all.
- Helpers (SECURITY DEFINER, `search_path` pinned, stable): `public.current_role()`, `public.is_admin()`, `public.is_active_user()`. They read `profiles` by `auth.uid()`, which avoids recursive-policy problems.
- RLS **enabled and forced** on every business table; no policy → no access. Anonymous role gets nothing (login goes via Edge Function).

| Table | Admin | Staff |
|---|---|---|
| profiles | read all; manage via Edge Function | read all (names for display); update own `display_name` only |
| customers | CRUD/archive | CRUD/archive |
| orders, order_items | CRUD/cancel, reopen | create, update, mark Done, cancel own-unshipped; no financial edits after `completed`; no reopen |
| product_styles, size_charts, size_chart_measurements | CRUD/archive | read |
| vendors, purchases, purchase_items | CRUD/receive | **no access** (contains costs) |
| inventory_items | CRUD/archive | read (no cost columns exist here) |
| stock_movements | read; insert via `adjust_stock` / `receive_purchase` only | read; insert only through order functions |
| audit_log | read | none |
| app_settings | read/update | read |

- No INSERT/UPDATE/DELETE policy on `stock_movements` or `audit_log` for any client role: writes are by SECURITY DEFINER functions/triggers only, so both are append-only.
- Role/`is_active`/`username` changes on `profiles` are blocked at trigger level for non-admins (prevents self-promotion) and are performed through the Edge Function.
- Tests: SQL/pgTAP tests assert, per table, that staff/anon/inactive users can/cannot select, insert, update, delete.

## 8. Defaults adopted (override any)

- Line total = Σ item prices; order total = line total + courier charge.
- Paid/COD is `payment_type`; `collection_status` separate.
- Item No. = per-order line number.
- Currency configurable in `app_settings`, default `LKR` (2 minor-unit digits). Snapshotted on each order, so later changes never reinterpret old amounts.
- Stock deducted when an item is marked Done.
- Plus mine: one order item = one garment (no quantity column); at most one sticker per item; reservation on order creation; reserve warns but does not block; Done blocks if on-hand would go negative; staff cannot see vendor/cost data.

## 9. Phased build plan

Each phase ends only when `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` and DB tests pass, and results are reported verbatim.

| # | Phase | Contents | Exit checks |
|---|---|---|---|
| 0 | Foundation | Vite + React + TS strict scaffold, ESLint, Vitest, design tokens (calm palette, focus rings, AA contrast), app shell + responsive nav, `.gitignore`, `.env.example`, Supabase CLI init, Vercel config, `docs/DECISIONS.md` | build, typecheck, lint, unit tests; manual responsive check at 375/768/1280 |
| 1 | Auth & access | `profiles`, `app_settings`, `audit_log`, helper functions, audit trigger, Edge Functions, login/forgot/set-password, user admin screen, route guards | pgTAP RLS tests; login happy/unhappy path; confirm no service key in bundle (grep build output) |
| 2 | Catalog | `product_styles`, `size_charts`, `size_chart_measurements`, `vendors`, `inventory_items`; list/form/archive UIs | constraint tests, form retention test, empty/error states |
| 3 | Purchasing & stock | `purchases`, `purchase_items`, `stock_movements`, `receive_purchase`, `adjust_stock`, levels view, low-stock list | ledger invariants tests (on_hand never <0, immutable), concurrency test |
| 4 | Orders | `customers`, `orders`, `order_items`, ID/line/totals triggers, reserve/deduct/cancel RPCs, status flow, payment/COD, order list/detail/print slip | totals, numbering, reserve/deduct matrix tests, RLS tests |
| 5 | Polish | dashboard (open orders, pending COD, low stock), audit viewer, CSV export, a11y pass (axe), backup/restore notes, Vercel production deploy | axe clean on key screens, manual keyboard pass |

Remaining setup (user-side, at implementation time): create Supabase project, set Vercel env vars, install Supabase CLI, create first Admin, configure SMTP for invite/reset emails (Supabase default mailer is rate-limited).

## 10. Blocking questions

1. **Recovery email**: does every staff member have their own real email? (If not, they'd need an admin-assisted reset only, which weakens recovery.)
2. **"Completed" means what**: dispatched to courier, delivered, or delivered **and** COD cash collected? Default I'll use: *dispatched and, for COD, collection = collected/remitted*.
3. **One garment per order item**: is it true that an item is always exactly one tee with at most one sticker design (no quantity or front+back stickers)? This fixes the order_items shape.
4. **Staff visibility of costs**: confirm staff must **not** see vendors, purchase prices or order margins.

No other question blocks the design; everything else uses the defaults in §8.
