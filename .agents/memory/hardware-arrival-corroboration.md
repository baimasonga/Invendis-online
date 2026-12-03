---
name: Hardware arrival corroboration
description: Durable rule for deciding whether a dispatch may be marked Arrived.
---

Independent hardware-tracker GPS is the authoritative source for vehicle arrival. Mobile GNSS may be captured and linked as supporting evidence, but it must not independently transition a dispatch to Arrived.

**Why:** A field phone can be inaccurate, moved separately from the vehicle, or manipulated; the tracker provides an independent vehicle-presence signal.

**How to apply:** Require a server-derived dispatch/vehicle link, precise distribution-site coordinates, a fresh in-zone hardware fix, and idempotent evidence storage before allowing the arrival transition. Prefer the verified hardware evidence when linking a PoD.

The authority rule must hold across polling, inbound webhooks, mobile ingestion, offline synchronization, and operator labels—not only the arrival endpoint.

**Why:** A separate polling path previously bypassed the precise-site and freshness checks, and shared phone/tracker timestamps suppressed independent observations.

**How to apply:** Keep hardware ingestion watermarks independent of phone timestamps, retain tracker linkage while deliveries are active after arrival, and distinguish map proximity from persisted arrival.