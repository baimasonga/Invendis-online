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
node --experimental-strip-types --test tests/legacy-pod-recovery*.test.* tests/owned-pod-queue.test.ts tests/queue-session-boundaries.test.mjs
```
