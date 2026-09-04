---
name: PK sequence safety
description: Use database-generated integer IDs; explicit-ID imports must synchronize the PostgreSQL sequence before normal inserts resume.
---

# PK sequence safety

Application inserts should let PostgreSQL generate integer primary keys. Do not calculate `MAX(id) + 1` in API or browser code because concurrent requests can choose the same ID.

**Why:** Earlier seed imports used explicit IDs without advancing sequences, but the application-owned sequences were repaired in September 2026. Route-level `MAX(id) + 1` workarounds trade one failure mode for a race condition.

**How to apply:** Omit integer IDs from ordinary inserts. If a migration or controlled import must supply explicit IDs, finish that same operation by setting the table sequence to the current maximum ID. Verify the column has a serial/identity default before switching an existing flow to generated IDs.

**Excel import extra:** Item names from Excel may carry trailing `*` footnote markers. Strip `[*†‡§]+$` before the name-lookup so existing items are matched correctly and no spurious new items are created.
