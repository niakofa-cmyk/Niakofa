---
name: Niakofa Kids discovery
description: Product direction and release-claim rules for the Niakofa Kids discovery hub.
---

Niakofa Kids is a family discovery hub for things to play, watch, learn, create, and try. Keep it distinct from the actual game experience. Each advertised resource needs a working destination. War for Mars should be featured, but a Play Now action must open a verified public playable game, not an information page or an inaccessible staging build. Do not invent its release status, age rating, or safety claims.

War for Mars belongs at `/kids/wfm`, with project information at `/kids/wfm/about`. Keep Play Now unavailable until the actual game and signed-in flow are verified on Niakofa production. Do not substitute unrelated Niakofa sessions for an approved WFM test identity.

**Why:** The user selected the game-at-root route layout and explicitly required deployed gameplay and sign-in checks before marking Play Now verified. A successful HTTP response or socket handshake alone is not evidence of authenticated gameplay.

**How to apply:** Before adding a Kids game, video, activity, or launch link, verify its destination and availability. For WFM, verify the Niakofa-hosted `/kids/wfm` gameplay and sign-in flow before enabling Play Now; keep information on `/kids/wfm/about`. Label external resources clearly and keep parent guidance factual.
