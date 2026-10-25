---
name: Niakofa Kids discovery
description: Product direction and release-claim rules for the Niakofa Kids discovery hub.
---

Niakofa Kids is a family discovery hub for things to play, watch, learn, create, and try. Keep it distinct from the actual game experience. Each advertised resource needs a working destination. War for Mars should be featured, but a Play Now action must open a verified public playable game, not an information page or an inaccessible staging build. Do not invent its release status, age rating, or safety claims.

War for Mars uses `https://workspacewar-for-mars-production.up.railway.app/` as its public game entry point. Signed-out visitors see the landing page; signing in through the existing Clerk app opens the game UI. Keep `/kids/wfm` as information, separate from Play Now.

**Why:** The user wants Niakofa Kids to help families discover things they can actually use, and confirmed the WFM production entry URL and sign-in behavior.

**How to apply:** Before adding a Kids game, video, activity, or launch link, verify its destination and availability. For WFM, route Play Now to the public game entry and keep Learn More on `/kids/wfm`. Label external resources clearly and keep parent guidance factual.
