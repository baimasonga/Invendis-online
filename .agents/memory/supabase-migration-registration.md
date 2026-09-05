---
name: Supabase migration registration
description: How to reconcile migrations that were executed manually against the project's Supabase database.
---

SQL executed manually through the Supabase SQL editor can change the live schema without adding an entry to Supabase migration history. For reviewed, idempotent scripts, reapply them in order through the Supabase migration API so their names are registered; do not insert migration-ledger rows directly.

**Why:** Unregistered schema changes make later migration tooling believe required migrations are missing, while direct ledger edits falsely claim execution without validating the SQL.

**How to apply:** Compare live definitions and migration history first. Only reapply a script through the migration API after confirming it is idempotent and the live database already satisfies its prerequisites.