---
name: Supabase security-definer execution
description: SECURITY DEFINER RPCs must explicitly revoke default PUBLIC execution before granting service-role access.
---

For every server-only `SECURITY DEFINER` function exposed in the `public` schema, explicitly revoke execution from `PUBLIC`, `anon`, and `authenticated`, then grant it only to `service_role`.

**Why:** PostgreSQL grants function execution to `PUBLIC` by default. A service-role grant alone does not remove that default, so signed-in browser clients may still invoke privileged RPCs through PostgREST.

**How to apply:** Include explicit `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated` statements in the same migration that creates each privileged RPC, then verify `information_schema.role_routine_grants` and run Supabase security advisors.