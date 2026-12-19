# Merge and deploy checklist: the upgrade branches

Eight branches, each built on the one before. **Do them in this order; do not skip ahead.** Nothing here has been run against the hosted database or Vercel. Tick each box as you go.

| # | Branch | What it adds | Migration |
|---|---|---|---|
| 1 | `feat/customers-products-images` | Customers (recognised by mobile number), designs, products, variants, product pictures | `20261219000100` |
| 2 | `feat/stock-recipes` | Recipes, transfer stock, reservations, availability, product-based order lines | `20261219000200` |
| 3 | `feat/purchasing` | Purchase orders, goods received, supplier items, inbound stock | `20261219000300` |
| 4 | `feat/order-tracks` | Payment and delivery tracks, COD reconciliation | `20261219000400` |
| 5 | `feat/returns` | Returns, inspection, holds, refunds | `20261219000500` |
| 6 | `feat/production` | Press queue, QC, rework, scrap (off until an admin turns it on) | `20261219000600` |
| 7 | `feat/nav-ci` | Grouped sidebar, GitHub Actions CI | none |
| 8 | `feat/customer-merge` | Merge duplicate customers (admin), merged numbers lead to the kept customer | `20261219000700` |
| 9 | `feat/orphan-pictures` | Admin tool in Settings to find and remove unused picture files | `20261219000800` |
| 10 | `feat/price-lists` | Price history tab (admin), reads the audit log | none |
| 11 | `feat/supplier-payments` | Supplier payments and what is owed per purchase order (admin) | `20261219000900` |

## What changes for the people using the app

Read this before you merge so nothing surprises you or your staff.

- **Bank-transfer orders must be verified before dispatch.** Staff enter the bank reference or slip number on the order ("Payment and delivery"). An order cannot be dispatched until then. Existing "paid" orders are treated as already verified. COD orders are not affected.
- **Existing orders are backfilled, not changed.** Paid stays paid, COD with cash collected becomes "courier has the cash", dispatched becomes "in transit", completed becomes "delivered". Order totals, prices and statuses are not touched.
- **Customers are created from your existing orders** by mobile number (last 9 digits). Orders with the same number are linked to one customer. Details already typed on an order are never overwritten. Check the Customers page afterwards for numbers that look wrong.
- **Production tracking is OFF.** Nothing about how items are marked Done changes until an admin turns it on (Production page). Orders already In progress at that moment keep the old way.
- **New order form:** staff can now pick a product (design, colour, size). It needs a published recipe, so a product with no recipe cannot be ordered yet. The old "custom garment (advanced)" form still works.
- **Prices, recipes and supplier items start empty.** An admin enters recipes (Products), and optionally supplier codes and costs (Purchasing).
- **Pictures** are stored in a new **private** storage bucket (`product-images`, 5 MB, PNG/JPEG/WebP).

## Before anything touches the hosted database

- [ ] **Take your own backup** (do not rely on the plan's automatic one). From the project folder, with the project linked (`supabase link --project-ref <ref>`):
  ```bash
  supabase db dump --linked -f backup-schema.sql
  supabase db dump --linked --data-only -f backup-data.sql
  ```
  Keep both files somewhere private. They contain customer data. Do not commit them.
- [ ] Check Database → Backups in the Supabase dashboard so you know what the plan keeps and for how long.
- [ ] Pick a quiet time. The migrations are quick and additive (nothing is dropped or deleted), but the backfills touch every order.
- [ ] Tell staff the app may be briefly unavailable and what changes (see above).
- [ ] All eleven branches are pushed and, ideally, each pull request has a green CI run.
- [ ] You have clicked through the app locally on the final branch (see "Quick local check" below). Only automated tests have been run so far; nobody has used these screens in a browser.

## Step 1: merge the branches into `main`, in order

Merge one branch at a time, oldest first. Open a pull request for each branch (base `main` once the one before it is merged; GitHub re-points the next pull request automatically if you let it delete the merged branch), review, wait for CI, merge.

- [ ] 1. `feat/customers-products-images`
- [ ] 2. `feat/stock-recipes`
- [ ] 3. `feat/purchasing`
- [ ] 4. `feat/order-tracks`
- [ ] 5. `feat/returns`
- [ ] 6. `feat/production`
- [ ] 7. `feat/nav-ci`
- [ ] 8. `feat/customer-merge`
- [ ] 9. `feat/orphan-pictures`
- [ ] 10. `feat/price-lists`
- [ ] 11. `feat/supplier-payments`

Merging into `main` may start a Vercel deployment of the **new frontend**. If `main` deploys automatically, **do step 2 (migrations) first**, or pause Vercel's production deployments while you merge. The new screens expect the new tables; without the migrations they show "could not load" errors. The reverse is safe: the migrations on their own do not break the old frontend (they only add things), with one exception: the old frontend cannot verify bank transfers, so it cannot dispatch **new** bank-transfer orders. Keep that gap short.

Easiest safe order: backup → migrations → merge/deploy.

## Step 2: apply the migrations to the hosted project

- [ ] Preview what will run (changes nothing):
  ```bash
  supabase link --project-ref <ref>
  supabase db push --dry-run
  ```
  It should list exactly the nine files `20261219000100` to `20261219000900`, and nothing else. If it lists anything else, stop and find out why.
- [ ] Apply them:
  ```bash
  supabase db push
  ```
- [ ] If a migration fails, the push stops at that file and the later ones are not applied. Check the SQL editor to see what state it left (the Supabase CLI normally runs each file as one transaction, but confirm rather than assume). Do not edit a migration that has already been applied. Tell me the exact error.
- [ ] Check in the SQL editor:
  ```sql
  select count(*) from public.customers;                                   -- one per distinct mobile number in your orders
  select payment_status, count(*) from public.orders group by 1;          -- no nulls; paid orders show 'paid'
  select production_tracking from public.app_settings;                    -- false
  select id, public from storage.buckets where id = 'product-images';     -- exists, public = false
  ```
- [ ] No new Edge Function secrets are needed. Nothing to redeploy under `supabase/functions`.

## Step 3: deploy the frontend

- [ ] Vercel builds from `main`. No new environment variables are needed (`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` stay as they are).
- [ ] Confirm the production deployment finished and opens.
- [ ] Optional but recommended: in GitHub, Settings → Branches → protect `main` and require the `checks` job, so a failing build can never be merged again.

## Step 4: smoke test on the live site

Sign in as an admin and as a staff member (use real accounts; do not create test orders against real customers' numbers).

- [ ] The sidebar shows the groups: Overview, Products, Purchasing, Stock, Production, Orders, Settings. Staff do not see Users or Settings.
- [ ] **Customers:** the list looks right; open one and check its orders. Admin: the *Possible duplicates* tab lists customers sharing a name. Only merge two records you are sure are the same person: a merge cannot be undone from the app.
- [ ] **Products:** create a design, a product and its variants; add a picture (it appears; the first picture is the cover). As admin, write and publish a recipe.
- [ ] **New order:** type a mobile number that exists; the returning customer is recognised. Add a product line; a shortage shows a warning but does not block saving.
- [ ] **Purchasing:** create a purchase order, place it: Inventory → Availability shows the quantity as *inbound* and stock is unchanged. Receive part of it: stock rises by exactly that amount. Receive the same form twice quickly: only once counts.
- [ ] **Bank transfer order:** dispatch is refused until you verify with a reference. Verify, dispatch, mark delivered.
- [ ] **COD order:** mark cash collected; on **COD cash** record the courier's payment. A different amount asks for a note.
- [ ] **Returns:** start a return on a sent order; receive it; put an unprinted piece back on the shelf (stock +1), hold or scrap another. As admin, record a refund; it cannot exceed the order total.
- [ ] **Production (optional):** leave it off until you are ready. To try it, an admin turns it on, moves one *new* order to In progress, and works it through press and QC. Turn it off again if you do not want it yet.
- [ ] Reload `/orders`, `/production` and `/cod` directly; they open (single-page-app rewrite).

## If something goes wrong

There are no "down" migrations. In order of preference:

1. **Frontend problem only:** in Vercel, promote the previous deployment back to production (Deployments → the last good one → Promote). The database can stay as it is, because the new tables are additive. Remember the bank-transfer verification gap above.
2. **A migration failed:** nothing was half-applied. Fix forward with a new migration. Do not edit a file that has already been applied.
3. **Data is wrong after migrating:** restore from the backup you took in "Before anything touches the hosted database". Restoring replaces data, so it loses anything entered after the backup: only do it if the damage is worse than that. Ask me to help plan it first.
4. **Production tracking confuses staff:** an admin turns it off on the Production page. Existing jobs stay as history and orders go back to hand-ticking.

Each migration file ends with a rollback note listing what to drop by hand if nobody has used the feature yet.

## Quick local check before you merge

```bash
git checkout feat/nav-ci          # the last branch contains everything
supabase start
supabase db reset                 # LOCAL ONLY: wipes the local database and re-applies all migrations
npm run dev:seed-admin            # throwaway local admin 'owner'
npm run dev
```

Click through the smoke test above against `http://localhost:5173`. Never run `supabase db reset` against the hosted project.

## Known gaps (not blockers)

- Not yet built: price lists by variant, channel and date; un-merging customers; clean-up of picture files that were uploaded but never attached; supplier payments and invoices; refund suggestions; production timing reports.
- Nothing has been run against hosted Supabase or Vercel, and the Edge Functions have not been booted on Deno in the development environment (see README "Known limitations").
- Test runs on a `/mnt` drive under WSL occasionally time out starting a worker; re-run the affected file alone. This does not happen in CI.
