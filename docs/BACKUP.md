# Backup and restore

The Free plan has no downloadable backups, so take your own: **weekly, and before every migration**.

## Back up
Needs Docker running, the project linked (`supabase link --project-ref <ref>`) and `gpg`. From the project folder, in your own terminal:
```bash
bash scripts/backup.sh
```
It only reads from the live project. It writes one encrypted file, `~/store-backups/<date_time>.tar.gz.gpg`, containing:

| File | Contents |
|---|---|
| `roles.sql`, `schema.sql`, `data.sql` | Database, including login accounts and password hashes |
| `storage-policies.sql` | Who may read, upload and delete pictures (`schema.sql` leaves these out) |
| `files/` | The pictures in the `branding` and `product-images` buckets |
| `version.txt` | Git commit and applied migrations at the time |

Then:
1. Copy the `.gpg` file off this computer.
2. Keep the passphrase in a password manager. **A lost passphrase cannot be recovered.**

If the script fails, delete the folder it names: it is incomplete and not encrypted.

**Not in the backup:** Auth settings, SMTP settings, API keys, Edge Function secrets and Vercel environment variables. Note those down separately. Edge Functions are in this repository.

## Restore
Restore into a **new, empty** project. Never restore over the live one. Do not run `supabase db push` on it first.

Practise this every few months, using a spare project with its access limited to you, and delete it afterwards: it holds real customer data.

### 1. Unpack
```bash
mkdir -p ~/restore && chmod 700 ~/restore
gpg -d ~/store-backups/<file>.tar.gz.gpg | tar -xzf - -C ~/restore
cd ~/restore/<date_time>
cat version.txt
```

### 2. Load the database
Create the new project, then copy its **Session pooler** connection string (dashboard, *Connect*). Set the two paths below:
```bash
REPO=/path/to/react-admin-panel
read -rs -p 'Connection string of the NEW project: ' DB; echo
cp "$REPO/scripts/pre-restore.sql" .
docker run --rm -i -v "$PWD":/bk -w /bk postgres:17 psql \
  --single-transaction --variable ON_ERROR_STOP=1 \
  --file pre-restore.sql \
  --file roles.sql \
  --file schema.sql \
  --command 'SET session_replication_role = replica' \
  --file data.sql \
  --file storage-policies.sql \
  --dbname "$DB"
```
- `pre-restore.sql` must be first. Without it the new project is far more open than the original.
- Everything runs in one transaction: on an error nothing is loaded.
- `no privileges were granted for "citext..."` warnings are harmless.
- If it stops on `ALTER ... OWNER TO "supabase_admin"`, comment those lines out in `schema.sql` and run again.

### 3. Upload the pictures
```bash
NEW=<ref of the NEW project>
for bucket in branding product-images; do
  for dir in files/$bucket/*; do
    [ -e "$dir" ] && supabase storage cp -r "$dir" "ss:///$bucket/$(basename "$dir")" --remote=$NEW --experimental
  done
done
```
Run this from the unpacked folder. The CLI may need you to be signed in (`supabase login`).

### 4. Record the migrations
The migration history is not in the dump. From the project folder, check out the commit in `version.txt`, then mark as applied **only the migrations `version.txt` shows on the remote side**:
```bash
supabase migration repair --status applied <version> <version> ... --remote=$NEW
supabase migration list --remote=$NEW
```

### 5. Reconnect the app
Only needed when the new project replaces the live one.
1. Apply the [Auth settings](../README.md#auth-settings) and SMTP.
2. `supabase link --project-ref $NEW`, set the `SITE_URL` secret and deploy the Edge Functions ([README](../README.md#hosted-supabase-setup)).
3. Put the new URL and anon key in Vercel and redeploy. Everyone signs in again.

### 6. Check
- An admin and a staff member can sign in.
- Order, customer and stock counts look right, and pictures open.
- Signed out, the API returns no customer data.
- Supabase Security Advisor shows nothing new.

Afterwards, delete `~/restore`.

## What was tested
On 2027-01-01, with Supabase CLI 3.6.0, the backup script and steps 2 and 3 were run between two **local** stacks: row counts, permissions, access rules, triggers and pictures matched, and a sign-in worked. Not tested: the encryption step of the script, a hosted project, the `docker run ... postgres:17` wrapper, and steps 4 and 5.
