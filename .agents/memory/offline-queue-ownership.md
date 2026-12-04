---
name: Offline delivery ownership
description: Why ownerless legacy deliveries must not be assigned automatically on shared devices
---

Never assign an ownerless saved delivery to the next person who signs in, or infer its capturing officer from the dispatch's current assignment. Preserve the original record and media references without allowing submission under an unproven identity.

**Why:** Field devices can be shared and dispatches can be reassigned. Neither the current login nor the current assignment proves who captured historical evidence; guessing would misattribute delivery and media ownership.

**How to apply:** Changes to legacy recovery need a separate, explicit ownership-verification process. Sign-out must retain saved deliveries, and a fresh login by the original operational user may resume only work already attributed to that user.

Recovery is an independently evidenced supervisor attestation, not a waiver of
normal delivery verification. Global Admins and Project Managers may establish
ownership; district-scoped permissions alone do not authorize cross-account
attribution.

**Why:** Historical evidence can predate dispatch reassignment and district
changes. A supervisor's approval establishes attribution, not that delivery
submission or local import succeeded. Keep those outcomes distinct in audits.

**How to apply:** Do not turn a recovery approval into permission to sync as the
supervisor or bypass current delivery checks. Retain originals and completed
import receipts unless a separately approved retention policy replaces this
conservative preservation rule.

Inactive historical owners use a separately approved Admin account-reactivation
decision, followed by a separate ownership/import approval and personal sign-in
by the original officer. Reactivation restores normal account access, not a
delivery-limited or expiring exception. If restoring access is prohibited or
the officer cannot personally sign in, retain the blocked evidence for review.

**Why:** A recovery supervisor may attest capture ownership without having
authority to restore a disabled account. Proxy submission would misattribute
the capture and media; pretending normal reactivation is a scoped exception
would hide the access it actually restores.

**How to apply:** Keep access approval and import/submission distinct in audits
and UI. Do not issue impersonation tokens, silently reactivate during import,
or replace an unresolvable historical owner with a current operational account.

Do not automatically garbage-collect unreferenced offline photo copies after an
interrupted save. Preserve them until ownership and deletion eligibility are
established, even when this leaves extra files on disk.

**Why:** A storage error can arrive after a queue write committed. Treating every
reported failure as an uncommitted save could delete the only durable evidence
for a delivery. Files without proven cleanup eligibility are safer to retain.

**How to apply:** Any future storage-reclamation feature must distinguish an
acknowledged submission or explicit owner deletion from interrupted copying and
ambiguous commits. Never sweep another officer's or historical recovery sources.
