# Deploy checklist

Everything is merged into `main`. There are no upgrade branches left to merge: this page is the order of work for putting `main` on the hosted Supabase project and Vercel. **Nothing here has been run against the hosted database or Vercel yet.** Tick each box as you go.

For the first-time setup of a hosted project (Auth settings, SMTP, Edge Functions, first admin) follow the [README](../README.md#hosted-supabase-setup). This page covers the migrations, what changed for the people using the app, and what to check afterwards.

## What is in `main` (38 migrations, applied in file-name order)

| Files | What they add |
|---|---|
| `20261212000100` to `20261212001200` | The base app: sign-in and roles, audit log, catalog, orders and pricing, reference data, inventory ledger, packing, settings and branding, hardening |
| `20261219000100` | Customers (recognised by mobile number), artworks, product pictures |
| `20261219000200` | Print stock per artwork and size, stock reservations, availability |
| `20261219000300` | Purchase orders, goods received, inbound stock |
| `20261219000400` | Payment and delivery tracks, COD reconciliation |
| `20261219000500` | Returns, inspection, holds, refunds |
| `20261219000600` | Production (added, then removed by `20261220000200`) |
| `20261219000700` | Merge duplicate customers |
| `20261219000800` | Tool to find and remove unused picture files |
| `20261219000900` | Supplier payments and what is owed per purchase order |
| `20261220000100` | **Order lines = one blank shirt + any number of prints.** Removes recipes, pre-made products, SKUs and "print work" stock |
| `20261220000200` | **Removes Production** (tables, queue, QC) |
| `20261220000300` | Supplier code and cost are remembered when a purchase order is placed |
| `20261220000400`, `20261220000500` | Returned printed shirts can be kept as **ready-made pieces** and used on orders |
| `20261220000600` | One picture per artwork |
| `20261220000700` | Orders go New -> Ready directly (no "In progress" step) |
| `20261220000800` | Saving an order applies new items before cancellations (swapping an item works) |
| `20261220000900` | An order whose delivery failed cannot be marked Completed |
| `20261220001000` | Wording of the printed-piece return message |
| `20261221000100` | `dashboard_report()`: sales, profit, items sold and best sellers for the new dashboard |
| `20261221000200` | Packing items in sizes: `group_name` + `variant`, full name built by the database |
| `20261221000300` | Several contact numbers per customer: add or remove other numbers (`add_customer_phone`, `remove_customer_phone`) |
| `20261221000400` | Other contact numbers on an order (`orders.extra_contact_numbers`); `save_order` takes and passes them on to the customer |
| `20261221000500` | `create_customer()`: a new customer and their other numbers saved in one step, all or nothing |
| `20261221000600` | Favicon and browser tab title: `app_settings.favicon_path` and `tab_title`; `public_branding()` also returns them (sign-in page) |
| `20261221000700` | Colours get a `sort_order` so they can be arranged by dragging, like the other lists |

What was decided and why is in [DECISIONS.md](DECISIONS.md).

## What the people using the app will notice

- **Orders are one blank shirt plus any number of prints.** Each print is an artwork, a print size and a place on the shirt (Front, Back...). Blank shirts, prints (counted per artwork and print size) and packing are all stock. Everything an order needs is held when it is saved and used up when it is dispatched. Cancelling gives it back. Stock may go short: the order form warns but never blocks.
- **Artworks replace Products.** The page is **Artworks** (a picture for the print supplier plus its print technique). Pre-made products, SKUs, recipes and the Production page are gone.
- **Order steps:** New -> Ready (every item ticked Done) -> Dispatched -> Completed. The tracking number is typed in the Dispatch step. Bank-transfer orders must be verified (bank reference) before dispatch. COD orders need the cash marked collected before Completed. A failed delivery blocks Completed until it is retried.
- **Stock in:** Inventory -> Receive stock handles blank garments, packing and prints in one form (cost and supplier optional), so old stock can be entered without purchase orders. Purchase orders are for new buying and for tracking what you owe.
- **Returns:** an unprinted shirt goes back on the shelf as a blank. A printed shirt in good condition is kept as a **ready-made piece** (it can be picked on a new order instead of a blank shirt and new prints); otherwise it is scrapped or held.
- **Pictures** are one per artwork, shrunk in the browser before upload, in the private `product-images` bucket (5 MB, PNG/JPEG/WebP).
- **Long lists are paged** (20 per page).

## Before anything touches the hosted database

- [ ] **Take your own backup** (do not rely on the plan's automatic one). From the project folder, with the project linked (`supabase link --project-ref <ref>`):
  ```bash
  mkdir -p ~/store-backups
  supabase db dump --linked -f ~/store-backups/backup-schema-$(date +%F).sql
  supabase db dump --linked --data-only -f ~/store-backups/backup-data-$(date +%F).sql
  ```
  The folder is outside the repository on purpose. Keep both files private: they contain customer data. Never copy them into the project or commit them.
- [ ] Check Database -> Backups in the Supabase dashboard so you know what the plan keeps and for how long.
- [ ] Pick a quiet time and tell staff the app may be briefly unavailable and what changes (see above).
- [ ] `main` is pushed and its CI run is green.
- [ ] You have clicked through the app locally (see "Quick local check" below).

### Only if the hosted project already holds data from an older version

A brand-new, empty project can skip this block: `supabase db push` simply builds everything.

Migrations `20261220000100` and `20261220000200` **drop things**. Check first, in the SQL editor:

```sql
-- orders written with the old product/recipe lines. Should be 0. If not, stop and ask before pushing.
select count(*) from public.order_items where sellable_variant_id is not null;
-- stock entered as "print work" (the new rule refuses new ones; old rows stay as history)
select count(*) from public.stock_movements where kind = 'print';
-- production history that will be deleted with the Production tables
select count(*) from public.production_jobs;
```

- Recipes, pre-made products, variants and SKUs, and the product pictures that are not attached to an artwork, are deleted by `20261220000100`. Artwork pictures are kept.
- Production jobs and events are deleted by `20261220000200`. Orders and items keep their statuses.
- Existing print-work stock stays in the history but no longer counts as stock. Enter the prints you hold per artwork and print size under Inventory -> Receive stock -> Prints.
- Restoring any of this means restoring the backup.

## Step 1: apply the migrations to the hosted project

- [ ] Preview what will run (changes nothing):
  ```bash
  supabase link --project-ref <ref>
  supabase db push --dry-run
  ```
  For an empty project it lists all 31 files. For an existing one it lists only the files after the last one applied. If it lists anything you do not expect, stop and find out why.
- [ ] Apply them:
  ```bash
  supabase db push
  ```
- [ ] If a migration fails, the push stops at that file and the later ones are not applied. The CLI runs each file as one transaction, but confirm the state in the SQL editor rather than assume. Do not edit a migration that has already been applied: fix forward with a new file.
- [ ] Check in the SQL editor:
  ```sql
  select version from supabase_migrations.schema_migrations order by version desc limit 1;   -- 20261221000700
  select id, public from storage.buckets where id = 'product-images';                         -- exists, public = false
  select to_regclass('public.production_jobs'), to_regclass('public.recipes');                -- both null
  select count(*) from public.customers;                                                      -- one per distinct mobile number in your orders
  ```
- [ ] No new Edge Function secrets are needed, and nothing under `supabase/functions` changed since the base release.

## Step 2: deploy the frontend

Merging into `main` may already start a Vercel deployment. The new screens expect the new tables, so **apply the migrations (step 1) first**, or pause Vercel's production deployments until they are in. The reverse order is not safe: the old frontend does not know the new order lines.

- [ ] Vercel builds from `main`. No new environment variables are needed (`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` stay as they are).
- [ ] Confirm the production deployment finished and opens.
- [ ] Optional but recommended: in GitHub, Settings -> Branches -> protect `main` and require the `checks` job.

## Step 3: smoke test on the live site

Sign in as an admin and as a staff member. Use test customers, not real customers' numbers.

- [ ] **Sidebar:** groups Overview, Products (Artworks, Price list), Purchasing, Stock, Orders (Orders, Returns, COD cash, Customers) and Settings (Reference data, Users, Settings). There is no Production page. Staff do not see Users or Settings.
- [ ] **Settings:** upload the business logo again if it is missing.
- [ ] **Artworks:** create an artwork with a print technique and one picture (a big photo is shrunk). Switch Thumbnails / List.
- [ ] **Inventory -> Receive stock:** add some blank shirts, a packing item and prints (artwork + print size). They appear on Stock levels and in History (prints included).
- [ ] **Purchasing:** create a purchase order, place it (Availability shows the quantity as inbound, stock unchanged), receive part of it (stock rises by exactly that). The supplier's code and cost are remembered for the next order.
- [ ] **New order (bank transfer):** one shirt with two prints (for example A4 Front and A4 Back). Saving holds 1 blank, 2 prints and the packing (Stock levels -> Reserved). Mark the items Done, mark the order Ready, verify the payment with a bank reference, type a tracking number and dispatch. Stock is used up. Mark delivered, then Completed.
- [ ] **Swap an item:** edit an order, add a second item and cancel the first in one save. It saves.
- [ ] **COD order:** mark the cash collected, complete it, then record the courier's payment on **COD cash**. A failed delivery blocks Completed.
- [ ] **Returns:** start a return on a sent order with a printed shirt: restock is refused, **Keep as ready-made piece** works (Inventory -> Availability -> Ready-made pieces). Start a new order with the same shirt and prints and tick **Use a ready-made piece**. An unprinted shirt goes back as a blank (+1). As admin, record a refund (it cannot exceed the order total).
- [ ] **Lists:** with more than 20 rows, the Showing / Previous / Next strip appears.
- [ ] Reload `/orders`, `/returns` and `/cod` directly; they open (single-page-app rewrite).

## If something goes wrong

There are no "down" migrations. In order of preference:

1. **Frontend problem only:** in Vercel, promote the previous deployment back to production. If the previous frontend is from before `20261220000100`, it cannot read the new order lines, so prefer fixing forward once the migrations are applied.
2. **A migration failed:** nothing was half-applied in that file. Fix forward with a new migration. Do not edit a file that has already been applied.
3. **Data is wrong after migrating:** restore from the backup you took above. Restoring replaces data, so it loses anything entered after the backup. Only do it if the damage is worse than that, and plan it first.

## Quick local check before deploying

```bash
git checkout main
supabase start
supabase db reset                 # LOCAL ONLY: wipes the local database and re-applies all migrations
npm run dev:seed-admin            # throwaway local admin 'owner'
npm run dev                       # http://localhost:5173
```

If invite and reset emails or the user pages cannot reach the Edge runtime, run `npm run dev:gateway` and set `VITE_SUPABASE_URL` to `http://127.0.0.1:54399` in `.env.local` (see the README). Click through the smoke test against `http://localhost:5173`. Never run `supabase db reset` against the hosted project.

## Known gaps (not blockers)

- Not built: price lists by channel and date, un-merging customers, supplier invoices, refund suggestions, an admin screen to write off ready-made pieces (the database function `adjust_ready_made` exists), scrapped pieces shown as a recorded loss in Inventory.
- Inventory History shows the latest 200 entries.
- Nothing has been run against hosted Supabase or Vercel, and the Edge Functions have not been booted on Deno in the development environment (see README "Known limitations").
- Test runs on a `/mnt` drive under WSL occasionally time out starting a worker; re-run the affected file alone. This does not happen in CI.
