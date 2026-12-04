# Recovering older offline deliveries

Older deliveries saved before capturing-officer identities were recorded are
blocked from sync. Signing in or assigning a dispatch does not establish who
captured them.

## Supervisor procedure

1. Connect the original device to the network. Do not clear app data or remove
   local photos.
2. Sign in to the field app as an **Admin** or **Project Manager**, and open
   **Sync → Review older deliveries**.
3. Review each original record, including its capture time, farmer, dispatch and
   media references. Check independent evidence, such as a signed capture
   register and direct confirmation with the capturing officer.
4. Explicitly select the verified capturing officer. No officer is preselected.
   The current login and current dispatch assignment are not proof.
5. Describe the evidence checked, confirm the ownership statement, then choose
   **Approve and import for verified officer**.
6. A receipt confirms the durable import and shows the server audit number,
   approving supervisor, selected officer, approval time and evidence.
7. Sign out. The verified officer must sign in to see and sync their delivery
   using the normal delivery checks. Supervisor approval does not bypass those
   checks or change the dispatch assignment.

District Coordinators and other roles cannot perform this cross-account
recovery. Inactive users and non-operational accounts cannot receive imports.
Records that are malformed or marked already synced remain preserved for
support review, not automatically converted into new submissions.

## When the verified capturing officer is inactive

Do **not** choose the supervisor, the current login, or the current dispatch
assignee instead. The capturing officer and media owner must stay the original
officer, even if their employment or dispatch assignment has changed.

The supported historical-resolution path is **separately approved account
reactivation**, not proxy submission:

1. Review the original record on its original device as above. Inactive or
   unverified login accounts are labelled **Inactive / account review required**.
   Project Managers can review evidence but cannot restore access.
2. An **active Admin** must independently verify the capturing officer and media
   ownership, investigate why the account was disabled, and decide whether
   restoring access is allowed. Record the independent evidence, plus a separate
   reactivation reason and approval reference. Do not reactivate a security-blocked
   or departed officer merely to empty a device queue.
3. Confirm both ownership and **restoring normal account access**, then choose
   **Approve audited account reactivation only**. This restores the existing
   integer officer account and its uniquely matched login profile atomically,
   with a mandatory `REACTIVATE_LEGACY_POD_OWNER` audit. It does not create a user,
   reset credentials, issue a token, change roles, reassign a dispatch, copy
   evidence to the Admin, authorize an import, or submit a delivery.
4. Check the reactivation audit number. Ownership confirmation is reset.
   Independently approve the import in the normal recovery panel as a **separate
   action**. Then sign out and let the original officer sign in **personally
   using their own credentials** and run ordinary sync. All current dispatch,
   entitlement, arrival, OTP, face and media checks still apply. Reactivation
   does not grant access to a reassigned dispatch.
   If a delivery was already imported before the officer was deactivated, the
   panel fixes the owner to that existing receipt and offers reactivation only;
   no owner reassignment or second import is available.
5. Review import and sync acknowledgements separately from the reactivation
   audit. When the approved work is finished, an Admin must deactivate the
   account again through User Management if continued access is not approved.
   Reactivation is normal account access, **not** an expiring or delivery-limited
   session; it must never be presented as one.

The server refuses missing, duplicated or mismatched officer/profile identities,
non-operational owners and missing underlying login accounts. Resolve these
through an independently approved account review, never by changing historical
ownership or creating a replacement account. Auth-provider bans or lost login
credentials are not removed by this operation; use the established identity
verification/account recovery process.

If the original officer cannot personally sign in, reactivation is prohibited,
or normal sync rejects the historical delivery, leave the record blocked.
Preserve the device, originals and photos for authorized account/delivery
review. No supervisor impersonation or bypass endpoint is provided. A Project
Manager should arrange an Admin review on the original device, not export
credentials or assign the work to another user.

Reactivation audit failure rolls back both account flags. If a response is lost
after the transaction committed, reload the panel before retrying: it will show
the restored account. A repeated reactivation of an already active account
returns a conflict rather than a new access grant. The account audit includes
the exact original and fingerprint, original owner/media owner, verifying
Admin, evidence, reason, previous flags and linked profile. It is distinct from
`AUTHORIZE_LEGACY_RECOVERY`, `IMPORT_LEGACY_RECOVERY` and `SYNC_LEGACY_RECOVERY`.

### Database installation

Apply the tracked forward migration
`supabase/migrations/20261204010000_legacy_owner_reactivation.sql` through the
normal Supabase migration process before using reactivation. It grants RPC
execution only to `service_role`, never public/browser roles. No live account
is reactivated by installing it. The migration is tested in isolated PostgreSQL;
do not use the local Replit application database for Supabase app data.

## Failure and audit semantics

- Server approval is granted only after its audit entry is saved. An approval
  audit explicitly records **authorization**, not completed import or delivery.
  It includes the exact original record and its SHA-256 fingerprint.
- The owned delivery and local import receipt are saved together in one storage
  value. Media references are copied unchanged and attributed to the verified
  owner, never to the supervisor.
- If a response or local write fails, retry from the same device. The original
  shared queue is never rewritten or deleted. Even a write that commits before
  reporting an error is reloaded before a retry.
- Completed import receipts remain after delivery sync or queue-item removal,
  preventing repeat import on the same device.
- A lost server response can leave an authorization audit without an import.
  A later retry may record another authorization; this is not a second delivery.
- Keep the device and originals until normal sync succeeds. Local media files
  must still exist; retaining their references cannot recreate deleted photos.

## Regression checks

```sh
node --experimental-strip-types --test tests/legacy-pod-recovery*.test.* tests/legacy-owner-reactivation*.test.* tests/legacy-recovery*.test.* tests/owned-pod-queue.test.ts tests/queue-session-boundaries.test.mjs
```
