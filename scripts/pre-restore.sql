-- Run BEFORE schema.sql when restoring into a new Supabase project (see docs/BACKUP.md).
-- A new project gives anon and authenticated broad rights on every new table and function, and the dump only adds
-- grants, it never removes them. Without this, signed-out visitors end up with table grants and staff lose their
-- column restrictions. The dump puts the project's default privileges back at the end.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;
