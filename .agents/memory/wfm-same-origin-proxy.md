---
name: WFM same-origin proxy
description: Preserve browser origin checks and same-origin routing for War for Mars APIs proxied through Niakofa.
---

Keep WFM API traffic on Niakofa's same-origin routes. Rewrite redirects only when their destination is the configured WFM API origin and remains under an allowlisted WFM API path; preserve redirects to external identity providers. Forward an explicit browser `Origin` unchanged. When a same-origin request omits it, infer the public origin from forwarded host/protocol only if it is present in production `ALLOWED_ORIGIN`.

**Why:** Clerk's API can require `Origin` even on same-origin GET requests, and its script endpoint can redirect to the Railway API hostname. Niakofa's CSP permits same-origin scripts but blocks that service hostname.

**How to apply:** Keep redirect rewriting limited to WFM API responses and fixed API paths. Do not loosen the global CSP or replace an explicit incoming origin with a trusted one.
