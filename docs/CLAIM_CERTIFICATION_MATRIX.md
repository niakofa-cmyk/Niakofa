# Claim flow certification matrix

**Status: local synthetic/code evidence only. This is not a production certification.**

Evidence date: 2026-12-27. Application source reviewed at
`8e982e42ece7bbb5d5d517391f4bc4b2883eb21a` before this test/documentation
update. No production data, real payments, or real arrival evidence was used.

## Current matrix

| Area | Current evidence | Status and limits |
| --- | --- | --- |
| Authentication and ownership | `POST /requests/:id/claim` uses `requireAuth` and `requireApproved`; the helper ID comes from the verified token, not the body. `lifecycle.test.ts`: “returns 401 when no Authorization header”, “returns 403 when requester tries to claim own request”, and “returns 200 when a different user claims an open request”. | Source and route tests pass. The current focused suite does not separately submit claims as pending and suspended actors. |
| Eligibility and travel | The route checks request moderation state, self-claim, sensitive-category clearance, and non-emergency travel distance/location. `bug-15b-15c.test.ts`: exceeded limit, emergency bypass, default 15-mile limit, within-limit success, and missing-location failures. `request-moderation-hold.test.ts` covers held-content visibility; the claim route itself rejects held requests. | Focused tests pass. Claim rate limiting is wired at 10 attempts per 15 minutes but has no behavioral test in this evidence set. |
| Concurrent and repeated claim | The claim transaction updates only a request whose status is `open` and moderation state is approved; a lost race returns 409. The isolated local PostgreSQL runtime test races two eligible helpers and verifies one 200, one 409, one assigned helper, and one persisted dispatch event. Same-helper retry returns the committed row without duplicate event, message notification, or payment record. | Runtime tests pass against a disposable loopback database. Cancelled, completed, and expired requests reject claims; malformed and unknown IDs fail closed. Body-supplied helper/request IDs do not override authenticated identity or the URL target. |
| Blocked pairs and helper mode | The claim route has no reciprocal blocked-pair check and does not require `helper_mode_active`; the UI toggle is not server authorization. | Unresolved policy gaps. No behavior was changed. |
| Identity and business accounts | `sensitive-helper-gate.test.ts` covers the Verified-tier plus identity/background-clearance gate. It applies to childcare, senior care, and medical categories; other categories do not use this gate. | Sensitive-category tests pass. No separate business-account claim rule was found. Broader identity rules remain a policy decision. |
| Payment authorization | Personal immediate-pay requests with an amount due remain `pending_payment` until the payment and any required travel authorization are confirmed; claim requires `open`. Emergency requests follow the existing no-checkout-delay path. `stripe-money-moving.test.ts` exercises mocked webhook ordering, replay, and held-request release. | Source and mocked/test-only payment checks reviewed. No real Stripe charge, authorization, or payout was attempted; no direct claim-versus-pending-payment integration test was found. |
| Cancellation and rematch | Helper release clears the assignment/progress fields and reopens the request; requester withdrawal closes it. The route sends nearby-helper rematch notices and a requester notice. `cancellation-policy.test.ts` covers settlement rules; `cancellation-lifecycle.test.ts` covers timeout/refund transitions. | Source, policy, and worker tests pass. No focused API test currently exercises helper release, rematch delivery, and reassignment end to end. |
| Dispatch socket updates | `REQUEST_ACCEPTED`/`request_updated` remain authenticated dispatch broadcasts so map/list clients can refresh. The broadcast serializer removes exact request coordinates and private fields before live delivery or replay. | Kept as the approved dispatch behavior for this matrix. These sanitized status frames are not participant-private notifications. |
| Exact helper tracking | `helper_location` is sent only to requesters of active matched requests. `helper-tracking-privacy.test.ts` checks target eligibility, forged/ambiguous matches, sanitization, and replay boundaries. `helper-tracking-privacy.integration.test.ts` runs synthetic local accounts and verifies exact fixes reach only the matched requester, stop after cancellation/completion, and are not replayed. | Focused unit and local runtime tests pass. The synthetic suspended account is expected to be rejected at WebSocket registration. |
| Emergency destination and arrival GPS | HTTP serialization allows exact emergency destination coordinates only to the requester, active admin, or eligible matched helper; unrelated viewers receive fuzzed coordinates. Request broadcasts fuzz coordinates and strip arrival GPS. | Unit and local runtime privacy tests pass. This does not certify real arrival evidence. |

## Exact test runs

The focused API run passed **13 suites / 134 tests**:

- `src/__tests__/lifecycle.test.ts`
- `src/__tests__/integration-lifecycle.test.ts`
- `src/__tests__/sensitive-helper-gate.test.ts`
- `src/__tests__/helper-tracking-privacy.test.ts`
- `src/__tests__/request-nearby-public.test.ts`
- `src/__tests__/request-participant-public.test.ts`
- `src/__tests__/request-payment-type.test.ts`
- `src/__tests__/cancellation-policy.test.ts`
- `src/__tests__/cancellation-lifecycle.test.ts`
- `src/__tests__/stripe-money-moving.test.ts`
- `__tests__/community-pool-claim-scope.test.ts`
- `src/__tests__/bug-15b-15c.test.ts`
- `src/__tests__/request-moderation-hold.test.ts`

With `HELPER_TRACKING_PRIVACY_RUNTIME_TEST=1` against the local synthetic
`niakofa_dev` database, `src/__tests__/helper-tracking-privacy.integration.test.ts`
passed **6 tests**. Its fixture was updated to expect the existing suspended
account WebSocket rejection; application behavior was not changed.

`bash scripts/run-request-claim-race-runtime.sh` created an isolated disposable
loopback PostgreSQL database, applied the existing migrations there, ran the
synthetic claim route, then removed the temporary cluster. The new
`request-claim-race-runtime.integration.test.ts` passed **4 tests**:

- Two eligible helpers racing for one open request: exactly one success and one conflict.
- Same-helper retry: stable assignment and no duplicate dispatch event, notification, or payment record.
- Cancelled, completed, and expired requests plus malformed/unknown IDs: rejected without side effects.
- Forged body IDs: ignored; authenticated helper and URL request remain authoritative.

The full gates after the claim-race test and matrix update passed:

- API: 161 suites passed, 8 skipped; 1,077 tests passed, 26 skipped.
- API new-endpoint checks: 19 tests passed.
- API utility/build-metadata checks: 20 tests passed.
- Frontend: 757 tests passed.
- Typecheck, lint, and build passed. Lint's contract checks passed 13 tests.

## Still not certified

- Production run on the served commit; no production accounts or data were used.
- Real card payment, travel authorization, payout, or refund; Stripe checks above are mocked.
- Real arrival/GPS evidence or physical-device notification/live-update acceptance.
- Dedicated route tests for pending/suspended claim actors, claim rate limiting,
  and helper cancellation/rematch.
- Community Pool region blocking beyond the focused decision-unit tests.

## Policy gaps retained without implementation

1. Claims do not check reciprocal blocked pairs.
2. Claiming does not require the helper-mode toggle.
3. Identity clearance applies only to sensitive categories.
4. No separate business-account claim rule exists.
5. Arrival evidence remains a policy decision; no arrival rule was added.

## Controlled production acceptance

Production certification still requires separately approved disposable
accounts, an exact served-commit check, a cleanup plan, and explicit approval
for any mutating scenario. Do not use real payments or test real arrival
evidence until those gates are authorized.
