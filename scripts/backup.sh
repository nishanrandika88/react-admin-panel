#!/usr/bin/env bash
# Full backup of the Supabase project: database, Storage access rules and Storage files, then encrypted.
# It only reads from the project. Restore steps: docs/BACKUP.md
#
#   bash scripts/backup.sh            back up the linked (live) project
#   bash scripts/backup.sh --local    back up the local stack (for testing)
#
# BACKUP_ROOT  where backups go (default ~/store-backups; must be outside this repository)
# NO_ENCRYPT=1 keep the plain folder and skip encryption (test data only)
set -euo pipefail
umask 077

target=(--remote)
[[ "${1:-}" == "--local" ]] && target=()

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
root="$(realpath -m "${BACKUP_ROOT:-$HOME/store-backups}")"
[[ "$root/" == "$repo/"* ]] && { echo "BACKUP_ROOT must be outside the repository." >&2; exit 1; }
out="$root/$(date +%F_%H%M%S)"
mkdir -p "$out/files"
trap 'echo; echo "Backup FAILED. Delete the incomplete, unencrypted folder: $out" >&2' ERR

echo "1/4 Database"
supabase db dump "${target[@]}" --role-only -f "$out/roles.sql"
supabase db dump "${target[@]}" -f "$out/schema.sql"
# storage.objects is left out: uploading the files during a restore creates those rows again
supabase db dump "${target[@]}" --data-only --use-copy \
  -x storage.objects -x storage.buckets_vectors -x storage.vector_indexes -f "$out/data.sql"
grep -qE 'COPY "?auth"?\."?users"?' "$out/data.sql" || { echo "Login accounts are missing from data.sql." >&2; false; }

echo "2/4 Storage access rules"
supabase db dump "${target[@]}" --schema storage -f "$out/storage-schema.tmp"
awk '/^CREATE POLICY/{p=1} p{print} p&&/;[[:space:]]*$/{p=0}' "$out/storage-schema.tmp" > "$out/storage-policies.sql"
rm "$out/storage-schema.tmp"
[[ -s "$out/storage-policies.sql" ]] || { echo "No Storage access rules found." >&2; false; }

echo "3/4 Storage files"
for bucket in branding product-images; do
  listing="$(supabase storage ls -r "ss:///$bucket" "${target[@]}" --experimental)"
  if grep -qE '"paths": *\[\]' <<<"$listing"; then echo "  $bucket: empty"; continue; fi
  supabase storage cp -r "ss:///$bucket" "$out/files" "${target[@]}" --experimental >/dev/null
  echo "  $bucket: $(find "$out/files/$bucket" -type f | wc -l) files"
done

# what the database was running when this was taken; needed after a restore
{ echo "commit $(git rev-parse HEAD)"; supabase migration list "${target[@]:---local}"; } > "$out/version.txt"

if [[ "${NO_ENCRYPT:-}" == "1" ]]; then echo "4/4 NOT encrypted: $out"; exit 0; fi

echo "4/4 Encrypt (choose a passphrase and save it in a password manager)"
GPG_TTY="$(tty)"; export GPG_TTY
archive="$out.tar.gz.gpg"
tar -czf - -C "$root" "$(basename "$out")" | gpg --symmetric --output "$archive"
echo "Type the passphrase once more to check that the file opens."
gpgconf --reload gpg-agent
gpg --decrypt "$archive" | tar -tzf - >/dev/null
rm -rf "$out"
echo "Done: $archive"
echo "Now copy it off this computer."
