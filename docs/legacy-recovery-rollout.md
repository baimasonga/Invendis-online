# Recovery acknowledgements rollout

Apply `supabase/migrations/20261204000000_legacy_recovery_acknowledgements.sql`
to the application's **Supabase** database through the established migration
process before releasing the API and updated field app. Do not use the Replit
PostgreSQL database for application data or run Drizzle schema push.

The migration is additive and repeatable: it retains all original authorization
audits and adds a service-only acknowledgement table and transaction. Register
it in Supabase migration history when applying it. It has been exercised against
an isolated PostgreSQL database; this code change does not apply it to a live
database or publish an app.

Deploy the API/web changes before distributing an updated field app. Old apps
continue to import locally but do not send acknowledgements. Updated apps
upgrade existing local recovery receipts on the next eligible login, then retry
acknowledgements on login, every minute, and when syncing/recovering.

## Interpreting status

- **Approval only:** authorization exists, no durable import was acknowledged.
- **Imported on device:** a device acknowledged its saved receipt; successful
  PoD submission has not been confirmed.
- **PoD synced:** an acknowledgement was linked to an actual persisted PoD
  matching the original owner, farmer, dispatch, and stable submission key.
  This is **not** delivery verification, approval, or stock reconciliation.

Device identifiers are installation-local random identifiers, not hardware IDs.
Each approval may have receipts from multiple devices. Displayed acknowledgement
times are server receipt times, not claims about when the device was online.
An approval with no acknowledgement may represent an offline device, an older
app, or an interrupted import; do not infer failure or completion from absence.

Original legacy records and local receipts remain preserved. A local item that
was removed before this update cannot establish successful sync: it could have
been deleted. Such receipts can acknowledge import but are never upgraded to
synced just because the queue item is missing.

If an acknowledgement response is lost, retrying the same approval/device/stage
does not create another audit event. Successful submissions are retired together
with their PoD ID in one local checkpoint; acknowledgement outages must not
resubmit them. If that checkpoint fails ambiguously, the stable submission key
protects the subsequent submission retry.

## Verification

`pnpm test` includes queue/restart/interrupted-write cases, authenticated route
tests, and an isolated PostgreSQL transaction/concurrency test. The latter needs
local PostgreSQL binaries beside `psql` (or `PG_BINDIR` pointing to them), never a
live database connection. No test reads application data.
