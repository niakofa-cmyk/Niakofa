---
name: WFM same-origin proxy
description: Preserve browser origin checks and same-origin routing for War for Mars APIs proxied through Niakofa.
---

Keep WFM API traffic on Niakofa's same-origin routes. Rewrite redirects only when their destination is the configured WFM API origin and remains under an allowlisted WFM API path; preserve redirects to external identity providers. Forward an explicit browser `Origin` unchanged. When a same-origin request omits it, infer the public origin from forwarded host/protocol only if it is present in production `ALLOWED_ORIGIN`.

**Why:** Clerk's API can require `Origin` even on same-origin GET requests, and its script endpoint can redirect to the Railway API hostname. Niakofa's CSP permits same-origin scripts but blocks that service hostname.

**How to apply:** Keep redirect rewriting limited to WFM API responses and fixed API paths. Do not loosen the global CSP or replace an explicit incoming origin with a trusted one.

Shared HTTP servers need path-scoped, `noServer` WebSocket dispatchers. An attached `WebSocketServer({ server, path })` rejects upgrades for sibling paths before another listener can accept them.

**Why:** The isolated game proxy handshake passed tests but production returned HTTP 400 because Niakofa's earlier `/ws` handler rejected the game's path. A same-server coexistence test is required, not just a standalone proxy test.

**How to apply:** Exercise both the normal Niakofa socket and the game socket with the production listener ordering whenever changing upgrade routing.

A Production publishable-key prefix does not establish that the Clerk proxy is
usable. Check the public environment endpoint with the actual Niakofa Origin
before treating public authentication configuration as reachable.

**Why:** After the WFM build switched to a live key, the sign-in screen became
blank and the Clerk environment endpoint rejected the public host. Key presence
alone had missed this independently failing release prerequisite.

**How to apply:** Keep host/proxy reachability, connected-instance identity,
backend credential alignment, and authenticated gameplay as separate checks.
Do not modify a connected Development instance to repair an unrelated Production
instance, and do not infer a specific credential mismatch from `host_invalid`
alone.

When WFM switches from same-origin Clerk proxying to direct Production Clerk
access, its HTML documents need a route-scoped CSP allowance for the verified
Clerk hostname and Clerk's documented protection resources. Do not relax the
global Niakofa policy or reintroduce a failing proxy merely to avoid that change.

**Why:** A direct-access WFM build loaded successfully over HTTP but remained
blank because Niakofa's inherited script/connect policy excluded the direct
Production Clerk hostname. Healthy DNS, certificates, and deployments did not
catch this browser-only prerequisite.

**How to apply:** Preserve the server-owned security baseline and limit added
sources to actual WFM gameplay HTML, excluding the Kids hub and WFM about page.
Keep direct/proxy configuration checks distinct, and never certify sign-in from
a CSP fix alone.

Clerk's Production Frontend API proxy requires the Production domain's
`proxy_url` to be explicitly registered; Development proxying does not require
that setting.

**Why:** Clerk's official proxy guide documents this environment-specific
requirement. A working Development proxy therefore does not certify Production
host configuration.

**How to apply:** For this integration, verify the intended Production domain
registers `https://niakofa.com/api/__clerk` and that the WFM API sends that exact
proxy URL with the matching instance credential. A missing DNS record for the
key's frontend hostname alone does not disprove proxying, which is an alternative
to CNAME-based access. Do not patch a Development domain as a substitute.
