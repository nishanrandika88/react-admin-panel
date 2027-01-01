# react-admin-panel

Admin panel for a small T-shirt business: orders with automatic pricing, inventory (stock ledger), a product catalogue, admin-managed reference data, a dashboard, settings and staff access. Stack: React + TypeScript + Vite, Supabase (Postgres, Auth, Storage, Edge Functions), Vercel.

We buy blank garments, print work and packing materials; in-house we only heat-press, pack and arrange courier delivery. This is not a manufacturing system.

What was decided and verified, phase by phase, is in [docs/DECISIONS.md](docs/DECISIONS.md); the data model is in [docs/SCHEMA.md](docs/SCHEMA.md). **Nothing in this repository has been deployed to a hosted Supabase or Vercel project yet.** The hosted steps below are instructions, not a record of what was run.

## Contents
1. [Prerequisites](#prerequisites) · 2. [Local setup](#local-setup) · 3. [Environment variables](#environment-variables) · 4. [Migrations](#migrations) · 5. [First admin](#first-admin-bootstrap) · 6. [Hosted Supabase](#hosted-supabase-setup) · 7. [Auth settings](#auth-settings) · 8. [Storage](#storage-bucket) · 9. [Vercel](#vercel-setup) · 10. [Smoke test](#post-deploy-smoke-test) · 11. [Backup and rollback](#backup-and-rollback) · 12. [How sign-in and roles work](#how-sign-in-and-roles-work) · 13. [Checks](#checks)

## Prerequisites
- Node 20 or newer (built and tested on Node 24) and npm.
- [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) (built with 3.6.0) and Docker, for the local stack and the real-database end-to-end scripts.
- For deployment: a Supabase account (a project), a Vercel account, and an SMTP service for email (invites and password resets are emails; Supabase's built-in mailer is heavily rate-limited).
- Behind TLS inspection (e.g. Zscaler) the Edge runtime container cannot download its npm packages; see [docs/SETUP.md](docs/SETUP.md).

## Local setup
```bash
npm install
supabase start              # first run pulls many images; re-run if a pull times out
supabase db reset           # applies every file in supabase/migrations (wipes local data)
supabase status -o env      # shows API_URL and the anon/publishable key
cp .env.example .env.local  # paste the URL and anon key into it
npm run dev                 # http://localhost:5173
```
Local Edge Functions normally run with `supabase functions serve`. Where the Edge runtime cannot start, `npm run dev:gateway` serves the same handler code from Node on port 54399 and forwards everything else to the local API; point `VITE_SUPABASE_URL` at `http://127.0.0.1:54399` while using it. Local invite and reset emails are caught by Mailpit at http://127.0.0.1:54324. `npm run dev:seed-admin` creates a throwaway local admin (`owner`) for development only.

## Environment variables
Names and purpose only. Never commit values; `.env*` files are git-ignored except `.env.example`.

| Name | Where it is set | Purpose |
|---|---|---|
| `VITE_SUPABASE_URL` | Vercel (Production and Preview), `.env.local` | Project API URL used by the browser |
| `VITE_SUPABASE_ANON_KEY` | Vercel, `.env.local` | The public anon/publishable key. Public by design: Row Level Security is the guard |
| `SITE_URL` | Supabase Edge Function secret (`supabase secrets set`) | The app's public URL: allowed CORS origin and the link target in invite/reset emails |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Injected into Edge Functions by Supabase | You do not set these. The service-role key exists only inside Edge Functions |

**The service-role key must never be placed in Vercel, in any `VITE_*` variable, in a file in this repository, or in the browser.** Anything prefixed `VITE_` is compiled into the public JavaScript bundle.

## Migrations
Schema, Row Level Security, triggers, seeds and Storage policies all live in `supabase/migrations/` and are applied in file-name order.
- Local: `supabase db reset` (rebuilds from scratch) or `supabase migration up` (applies only new files).
- Hosted: `supabase link --project-ref <ref>` then `supabase db push`.
- **Never edit a migration that has been applied anywhere.** Add a new file instead.
- There are no "down" migrations; see [Backup and rollback](#backup-and-rollback).

## First admin bootstrap
There is no public sign-up, so the first admin is created once by hand. **Create the profile before the user opens any email link**: the app signs out anyone who has no active profile, so an invite opened first just lands on the sign-in page.
1. Check Authentication → URL Configuration first: Site URL = the production URL, and `<site>/reset-password` is in Redirect URLs (otherwise links fall back to the Site URL root).
2. Supabase dashboard → Authentication → Users → **Invite user** with the owner's real email. Do not open the email yet. (Locally you can use "Add user" with auto-confirm instead.)
3. In the SQL editor, using that user's UID from the Users list (placeholder values shown):
   ```sql
   insert into public.profiles (id, username, display_name, role)
   values ('<auth-user-uuid>', 'owner', 'Owner Name', 'admin');
   ```
4. Open the invite email and follow the link. A dashboard invite lands on the Site URL; if it does not show "Choose a password", go to `<site>/forgot-password`, enter the username, and use the reset email, which goes to `/reset-password`. (Reset emails are only sent once the address is confirmed, which opening the invite link does.)
5. Sign in with that username. Every other user is invited from the **Users** page, which sends them straight to `/reset-password`; admins never type or see anyone's password.

## Hosted Supabase setup
1. Create a project; note the **Project URL** and **anon key** (public) and keep the **service-role key** private.
2. Set the [Auth settings](#auth-settings) below **before** inviting anyone.
3. Apply migrations: `supabase link --project-ref <ref>` then `supabase db push`. This also creates the Storage bucket and its policies.
4. Deploy the Edge Functions and their one secret:
   ```bash
   supabase secrets set SITE_URL=https://<your-site>
   supabase functions deploy username-login request-password-reset admin-create-user admin-update-user
   ```
5. [Bootstrap the first admin](#first-admin-bootstrap).
6. Reference data (categories, products, sizes, colours, print types, couriers and so on) is seeded from the owner's list. **Prices, purchase costs and air-freight rates are intentionally empty**: an admin enters courier rates under *Reference data*. Garment, print and packing costs come from stock receipts (Inventory); selling prices are set per product (*Products*) or on the order item.

## Auth settings
Mirror `supabase/config.jsonc` in the dashboard (Authentication):
- **Sign-ups: disabled.** Users exist only by admin invitation.
- **Minimum password length: 10.** Anonymous sign-ins off.
- **Site URL** = the Vercel production URL. **Redirect URLs**: add `<site>/reset-password` (and `http://localhost:5173/reset-password` for local work). Invite and reset links land on that page.
- **Recovery email requirement.** Every account has a real recovery email stored only in Supabase Auth; the username is an alias. An address counts as *verified* only after the invite link is accepted, and reset emails go only to verified addresses of active accounts. Staff therefore need working email addresses.
- **Email templates** (Authentication → Emails): *Invite user* and *Reset password* must keep the `{{ .ConfirmationURL }}` link so the user can set a password. Reword the text and add the business name if you like; do not remove the link.
- **Custom SMTP** must be configured; the default mailer allows very few emails per hour and invitations will silently stall.
- Leave refresh-token rotation on (the default).

## Storage bucket
Migration `20261212001100_settings_branding.sql` creates the `branding` bucket; there is nothing to click. It is **public** (the sign-in page shows the logo before anyone is signed in), limited to 512 KB and to PNG/JPEG/WebP (no SVG), and only admins can add, replace or delete files. Check after `db push`: Storage → `branding` exists, *Public* is on, and a staff account cannot upload from Settings (the menu item is hidden for staff). Only the logo belongs in this bucket.

## Vercel setup
1. Import the repository. `vercel.json` already sets the framework (Vite), build command, output directory `dist`, single-page-app rewrites and security headers.
2. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for **Production and Preview**. Do not add any other Supabase key.
3. Deploy. Then put the final production URL into Supabase (Site URL, Redirect URL, and `supabase secrets set SITE_URL=…`) and redeploy the Edge Functions if `SITE_URL` changed.
4. The Content-Security-Policy in `vercel.json` allows connections to `https://*.supabase.co` only. If you use a custom Supabase domain, add it to `connect-src` and `img-src`.

## Post-deploy smoke test
Run through this on the live site (production URL) with a real admin and a real staff account.
- [ ] The site loads over HTTPS; the sign-in page shows the business name (and logo, if one is set).
- [ ] Reloading `/orders` or `/settings` directly works (single-page-app rewrite).
- [ ] Sign in as admin (username, not email). Wrong password and unknown username show the same generic message.
- [ ] Users → invite a staff member; the invitation email arrives; the invitee sets a password and signs in.
- [ ] "Forgot your password" sends an email only for a verified account, and the screen looks identical for unknown usernames.
- [ ] Staff: Settings and Users are not in the menu; opening `/settings` or `/users` shows "Only administrators…"; Reference data is read-only.
- [ ] Admin: Settings → change the business name, save, see it in the menu without reloading; upload a logo; it appears in the menu and, signed out, on the sign-in page; remove it.
- [ ] Inventory: receive one packing item with a cost. Products: add one product with a price and margin. Reference data: check couriers and rates.
- [ ] Inventory → Receive stock for a garment; the count rises.
- [ ] New order: choose garment + print + packing + courier; the live total matches the saved order. With no price or purchase cost, the item asks for a price.
- [ ] Inventory shows the order's stock used; cancel the order; stock returns.
- [ ] Change the margin in Settings; the order saved earlier keeps its old margin and total.
- [ ] Deactivate the staff user: they cannot sign in again, and a session they already have open can no longer read or change anything.
- [ ] Dashboard counts match the Orders list filtered by each status.
- [ ] Browser console shows no Content-Security-Policy violations on any page (a violation means a blocked request).
- [ ] Phone (about 390 px): the menu opens as a drawer, tables become card lists, forms keep what you typed after an error.

## Backup and rollback
**Backups.** Hosted Supabase backups depend on your plan; check Database → Backups for what your plan includes and how long it is kept. Do not rely on it alone: before any migration on live data, take your own dump and keep it somewhere private (it contains customer names, addresses and phone numbers).
Write the files to a folder **outside this repository**, so they can never be committed:
```bash
mkdir -p ~/store-backups
supabase db dump --linked -f ~/store-backups/backup-schema-$(date +%F).sql
supabase db dump --linked --data-only -f ~/store-backups/backup-data-$(date +%F).sql
```
Database backups do **not** include Storage files (the logo); keep the original logo file.

**Rollback.** Migrations only go forward.
- *App only:* in Vercel, promote the previous deployment (instant). Safe as long as the database change was additive.
- *Database:* write a new corrective migration that reverses the change; do not edit or delete the applied one. If data was damaged, restore from a backup (Supabase point-in-time restore where the plan has it, or your own dump into a fresh project) and accept losing what was entered since.
- *Order of a release:* apply migrations first, then deploy the app that needs them. A new app against an old database is the failure to avoid.
- Nothing is ever deleted by the app: orders, users, prices and reference data are cancelled, deactivated or archived, and the audit log is append-only, so most mistakes can be fixed in the app instead of by restoring.

## How sign-in and roles work
Supabase Auth signs people in by email, so the username is an **alias**:
1. The sign-in form posts `{username, password}` to the `username-login` Edge Function. Using the service-role key (which exists only as an Edge Function secret) it finds the email for that username and calls Supabase's normal `signInWithPassword`, returning **only tokens**, never the email.
2. The browser hands the tokens to `supabase.auth.setSession`; from then on it is an ordinary Supabase session and Row Level Security applies.
3. Unknown user, wrong password and deactivated account all give the same generic 401.
4. Passwords exist only inside Supabase Auth (hashed). Nothing in this app stores, logs or audits them.
5. **Remember me:** unticked (default) keeps the session in `sessionStorage` (gone when the browser closes); ticked uses `localStorage`.

| | Admin | Staff |
|---|---|---|
| Users: invite, change role, deactivate | yes | no |
| Settings (name, currency, time zone, margin, logo), reference data, stock adjustments, alerts | yes | read only (no Settings) |
| Orders: create, edit, cancel; receive stock | yes | yes |
| Audit log | yes | no |

This is enforced in the database (RLS, column-level grants, triggers), not only in the UI. Nobody can change their own role or active flag; the last active admin cannot be demoted or deactivated; there are no delete policies anywhere. A deactivated user's session stops working immediately because every policy checks the account is active. Staff can currently *read* the margin percentage and the cost per unit on stock receipts; if that should be hidden, it is a business decision to make (see DECISIONS.md).

## Checks
| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript, no emit |
| `npm run lint` | ESLint including accessibility rules |
| `npm test` | Unit/UI tests plus database and RLS tests on in-memory Postgres (PGlite). Slow on `/mnt/*` drives under WSL; if workers time out, run the affected files with `npx vitest run --maxWorkers=2 <files>` |
| `npm run build` | Typecheck then production build |
| `npm run test:e2e`, `:catalog`, `:reference`, `:orders` | Scripts against the **real local Supabase stack** (real Auth, PostgREST, Postgres). Run `supabase db reset` before each; they use throwaway users |

The same lint, typecheck, test and build run in GitHub Actions on every pull request and on pushes to `main` (`.github/workflows/ci.yml`; no secrets, never touches Supabase or Vercel). To make it block merging, turn on branch protection for `main` in GitHub and require the `checks` job.

Project layout: `src/` app · `supabase/migrations/` schema, RLS, seeds · `supabase/functions/` Edge Functions (`_shared/handlers.ts` holds the tested logic) · `db-tests/` database tests · `integration/` real-stack scripts · `docs/` plan, schema, decisions.

## Known limitations
- The Edge Functions have not been booted on Deno in the environment this was built in (TLS inspection blocked the runtime's download); the same handler code was exercised from Node against the real local stack. They must be checked after the first hosted deploy (the smoke test covers sign-in, invitation and reset).
- Nothing has been run against hosted Supabase or Vercel.
