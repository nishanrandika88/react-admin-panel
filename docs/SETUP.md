# SETUP

The full setup, environment variables, Auth settings, Storage bucket, Vercel steps, smoke-test checklist and backup/rollback notes are in the [README](../README.md). This file keeps only the note that does not fit there.

## Behind TLS inspection (e.g. Zscaler)
`supabase functions serve` fails with `UnknownIssuer` because the Edge runtime container downloads `@supabase/supabase-js` from npm and does not trust your corporate root CA, and the CLI does not forward `DENO_CERT`. Deployed functions are unaffected. Until that is solved locally, `npm run dev:gateway` and the `test:e2e*` scripts serve the same handler code from Node instead. `supabase/functions/_local-ca/` is git-ignored for experiments with a local CA copy.
