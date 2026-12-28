---
name: Nearby location fuzzing
description: Privacy rules for stable public location approximations and nearby-query prefilters.
---

Derive stable public-location offsets from a server-held key and a domain-separated entity scope; never seed them only from public IDs. Nearby-query candidate bounds must include the full fuzz envelope, and final inclusion, distance, ordering, and returned counts must depend only on the public approximation.

**Why:** Public request/helper IDs made the previous deterministic jitter reversible, while a tight SQL prefilter on exact helper coordinates exposed membership through repeated nearby queries.

**How to apply:** For a location-bearing discovery endpoint, test synthetic repeated probes against the exact stored source and verify that changing viewer coordinates can reveal no more than the intended approximate point.
