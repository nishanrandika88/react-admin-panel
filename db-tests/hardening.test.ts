// @vitest-environment node
// Guardrails: these fail if a later migration reopens a gap found by the security review.
import { beforeAll, describe, expect, it } from 'vitest'
import { freshDb, type Db } from './harness'

let db: Db
beforeAll(async () => { db = await freshDb() })
const rows = async <T>(sql: string) => (await db.query<T>(sql)).rows
const ownFns = `p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`

describe('database hardening guardrails', () => {
  it('every table is RLS-enabled and forced', async () => {
    expect(await rows("select c.relname from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and not (c.relrowsecurity and c.relforcerowsecurity)")).toEqual([])
  })
  it('every table has at least one policy', async () => {
    expect(await rows("select c.relname from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and not exists (select 1 from pg_policies p where p.schemaname='public' and p.tablename=c.relname)")).toEqual([])
  })
  it('anonymous users have no table or view privileges', async () => {
    expect(await rows("select table_name from information_schema.role_table_grants where table_schema='public' and grantee='anon'")).toEqual([])
  })
  it('nobody can delete or truncate through the API roles', async () => {
    expect(await rows("select table_name, privilege_type from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated') and privilege_type in ('DELETE','TRUNCATE')")).toEqual([])
  })
  it('every view runs with the caller\'s rights (security_invoker)', async () => {
    expect(await rows("select c.relname from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='v' and not coalesce('security_invoker=true' = any(c.reloptions), false)")).toEqual([])
  })
  it('every SECURITY DEFINER function pins its search_path', async () => {
    expect(await rows(`select p.proname from pg_proc p where ${ownFns} and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')`)).toEqual([])
  })
  it('every function of ours pins its search_path (definer or not)', async () => {
    expect(await rows(`select p.proname from pg_proc p where ${ownFns} and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')`)).toEqual([])
  })
  it('trigger functions are not executable by API roles', async () => {
    expect(await rows(`select p.proname from pg_proc p where ${ownFns} and p.prorettype='trigger'::regtype and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))`)).toEqual([])
  })
  it('anon can execute only public_branding()', async () => {
    expect((await rows<{ proname: string }>(`select p.proname from pg_proc p where ${ownFns} and has_function_privilege('anon', p.oid, 'EXECUTE') order by 1`)).map((r) => r.proname)).toEqual(['public_branding'])
  })
  it('SECURITY DEFINER functions that change data are not executable by anon', async () => {
    expect(await rows(`select p.proname from pg_proc p where ${ownFns} and p.prosecdef and p.proname <> 'public_branding' and has_function_privilege('anon', p.oid, 'EXECUTE')`)).toEqual([])
  })
  it('the audit log cannot be written or changed by API roles', async () => {
    expect(await rows("select privilege_type from information_schema.role_table_grants where table_schema='public' and table_name='audit_log' and grantee in ('anon','authenticated') and privilege_type <> 'SELECT'")).toEqual([])
    expect(await rows("select privilege_type from information_schema.role_table_grants where table_schema='public' and table_name='stock_movements' and grantee in ('anon','authenticated') and privilege_type in ('UPDATE','DELETE')")).toEqual([])
  })
})
