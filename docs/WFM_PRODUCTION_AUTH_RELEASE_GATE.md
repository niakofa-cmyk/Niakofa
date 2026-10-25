# WFM Production authentication release gate

The Niakofa route proxies a separately built War for Mars frontend and API.
Fix the environment in those owner-controlled WFM services, not by changing
Niakofa authentication or reusing a Niakofa session.

## Read-only preflight

```sh
node scripts/wfm-production-auth-check.mjs
node --test scripts/wfm-production-auth-check.test.mjs
```

The check makes bounded, anonymous GET requests to the sign-in HTML and its
same-origin game scripts. It does not sign in, create accounts, change settings,
read private game data, or write progression. It prints modes, not key contents.
When a Production key is found, it also checks the public
`/api/__clerk/v1/environment` endpoint with the Niakofa Origin header. A rejected
host, unavailable endpoint, or unexpected response blocks the check. Only
allowlisted error codes are reported, never raw provider responses.
Development, mixed, unavailable, and unknown configurations exit nonzero.
A zero exit means only that a Production publishable key was found in the public
build and a structurally valid public Clerk environment was reachable.
It does **not** prove which key is active, backend parity, a working login,
or playable gameplay. Lazy-loaded or runtime-only configuration may require
manual inspection; absence of evidence stays blocked.

## Owner-controlled remediation (not performed by the check)

1. Confirm the intended **Production** Clerk instance and the WFM API's intended
   game-data environment before changing anything. Do not assume Railway service
   names prove which identity or database environment is active.
2. Configure the WFM frontend's Clerk publishable key for that Production instance.
   Inspect the actual WFM source/build configuration for its variable name.
   Frontend build-time variables require rebuilding and redeploying WFM; changing
   Niakofa's proxy cannot replace a key embedded in the upstream bundle.
3. Configure the WFM API's Clerk secret/verification configuration to match the
   same instance through the provider's secure settings. Never paste passwords,
   secret keys, cookies, or session states into chat, source, or this report.
4. Verify the Production instance's allowed domain, proxy, sign-in redirect, and
   callback configuration for `https://niakofa.com/kids/wfm`. Preserve the
   same-origin `/api/__clerk` proxy and Niakofa origin checks.
5. After authorized deployment, rerun the preflight and confirm the rendered
   sign-in form no longer shows Development mode. Check frontend and API belong
   to the same intended instance and game-data environment.
6. Obtain explicit approval for an **already-approved WFM Production test account**
   and any progression writes. Development identities and unrelated Niakofa
   browser states are not substitutes. Use secure browser-state tooling rather
   than sharing a password.
7. Verify sign-in, callback, reload/session persistence, gameplay, and only the
   explicitly permitted progression operation through the live Niakofa route.
   Record deployed revision and results without credentials.

Keep `verifiedPubliclyReachable: false` and Play Now unavailable until both the
deployed gameplay route and Production sign-in flow have passed acceptance.
A local Development login or successful WebSocket handshake cannot release this
gate. Do not change accounts, keys, or deployment settings without authorization.
