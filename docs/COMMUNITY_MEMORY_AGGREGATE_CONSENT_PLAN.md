# Community Memory — Aggregate With Consent Plan

Owner decision: 2026-12-29. Status: plan only, not implemented.

## Decision

Remove the public `/stories` article page ("The Map Remembers", fictional
illustrative stories). Niakofa does not need a separate stories/article page
to build community memory, and fictional stories do not build trust.

Instead, community memory is aggregated from content members already create
in existing features — Moments/Sparks, Spirals, Exchange, gratitude, help
requests/offers, and civic resources — only with consent. No new page, no
extra submission burden, no invented stories.

This does not change the authenticated community stories/Sparks API or
persistence, which remain the short-form content layer.

## Principles

1. **Consent first, per use.** Posting in the app is not consent to be
   featured, quoted, counted publicly, or used in marketing. Each use
   (in-app aggregate, public aggregate, featured story, marketing) needs
   its own opt-in, revocable at any time.
2. **Aggregate by default, individual by exception.** Default output is
   counts and patterns ("12 grocery drop-offs completed in this
   neighborhood this month"), not names, faces, or narratives. An
   individual story is shown only with explicit consent from everyone
   identifiable in it.
3. **Coarse location only.** Neighborhood/ZIP-cluster level in any
   aggregate or featured item. Never exact addresses, exact pins, or
   routes. Exact location stays matched-only, as today.
4. **Minimum thresholds.** Suppress any aggregate cell below a minimum
   count (proposed: fewer than 10 contributing members or 10 events) so
   small groups cannot be re-identified. No zero-vs-small distinction
   that leaks presence.
5. **Withdrawal works.** Revoking consent removes the member's content
   from future aggregates and un-features any story, within a stated
   window, with an audit record. Deleting the source content also
   removes it from memory aggregates.
6. **Blocked pairs stay blocked.** Aggregation and featuring must respect
   existing blocked-pair, hidden-profile, and moderation-hold guards. A
   blocked or held item never surfaces to the other party or publicly.
7. **No sensitive categories.** Health, finances, immigration status,
   precise vulnerability, minors, and crisis content are excluded from
   aggregates and featuring regardless of consent, pending legal review.
8. **Honest labeling.** Real, consented, and dated — or not shown. No
   fictional, composite, or AI-generated stories presented as community
   memory.

## Sources (existing features only)

| Source | Aggregate signal | Individual featuring |
|---|---|---|
| Completed help requests/offers | counts by category, neighborhood, month; time-to-match bands | only with both parties' consent |
| Exchange pickups | counts by category/neighborhood | only with both parties' consent |
| Gratitude posts | counts; themes without quotes | quote only with author's consent |
| Moments/Sparks | counts of published Sparks by neighborhood | re-feature only with creator consent |
| Spirals | counts of active groups/sessions | group name only with host consent |
| Civic resources | resource usage counts | n/a |

Private messages, exact locations, payment details, and moderation
records are never sources.

## Proposed implementation slices

1. **Consent model.** Per-member consent flags per use (in-app aggregate,
   public aggregate, featuring, marketing), default off for public/
   featuring/marketing, with consent version, timestamp, and revocation.
   Server-enforced, fail closed.
2. **Aggregate job + read model.** Scheduled aggregation over the sources
   above into threshold-checked, coarse-location cells. No raw content
   copied into the aggregate store.
3. **In-app surface first.** A community-memory section inside existing
   Home/Community surfaces (no new tab, no new public page) showing
   threshold-checked aggregates for the member's neighborhood.
4. **Featuring flow.** Moderator-reviewed queue; consent check for every
   identifiable person; pseudonym option; expiry/re-confirmation date.
5. **Public aggregate (later, post-pilot).** Only after pilot metrics,
   legal/privacy review, and a named moderator with an SLA. Public copy
   states methodology, thresholds, and withdrawal contact.

## Pilot scope

- In-app aggregates only; no public aggregate, no marketing use.
- Two categories maximum, matching the narrowed pilot.
- Manual moderator review of anything individual.
- Metrics: consent opt-in rate, revocation rate, threshold-suppression
  rate, zero re-identification or blocked-pair leaks, zero featured items
  without recorded consent.

## Non-goals

- No public stories/article page; no fictional or composite stories.
- No scraping or importing members' content from other platforms.
- No selling or sharing community data; no advertising profiles.
- No Nia AI summarization of member content until Nia's deferred phase,
  and then only over consented, threshold-checked aggregates.
