# Claim flow certification matrix

**Status: local evidence only. This is not a production certification.**
Evidence date: 2026-12-27, code at commit 071ae39, local app and database,
synthetic accounts, goodwill requests only. No payment rows were created.

## Verified on the local app (HTTP)

| # | Case | Expected | Result |
| --- | --- | --- | --- |
| 1 | Requester creates a goodwill request | 201 | Pass |
| 2 | Requester claims own request | 403 | Pass |
| 3 | Approved helper claims | 200 | Pass |
| 4 | Second helper claims a claimed request | 409 | Pass |
| 5 | En route, arrived, complete (test coordinates) | 200 | Pass |
| 6 | Unverified helper claims childcare | 403 | Pass |
| 7 | Suspended helper | 403 | Pass |
| 8 | Unapproved helper | 403 | Pass |
| 9 | Helper beyond travel limit | 400 | Pass |
| 10 | No sign-in | 401 | Pass |
| 11 | Two helpers claim at once | one 200, one 409 | Pass |
| 12 | Winner repeats the claim | 200 | Pass |

The automated claim, lifecycle, sensitive-gate and waiver suites passed
(7 suites, 50 tests).

## Not certified

| Item | Why it is open |
| --- | --- |
| Real arrival with real GPS | Waits for controlled acceptance |
| Immediate or pay-it-forward payment and payout | No production payments allowed yet |
| Production run on the served commit | Needs approved disposable accounts and a cleanup plan |
| Two physical phones: notifications, live updates | Not run |
| Claim rate limit (10 per 15 minutes) | Read in code, not exercised |
| Community Pool region block for unlinked helpers | Seen once during setup; not a separate case |

## Policy questions (no code change until DeAndre approves)

These come from reading the claim route, not from a test.

1. **Blocked pairs:** a claim does not check whether helper and requester blocked each other.
2. **Helper setting:** an approved account can claim without having turned on "helper".
3. **Identity:** only sensitive categories require identity verification or a background check.
4. **Business accounts:** no separate claim rule.
5. **Arrival:** what evidence counts as arrival is a policy decision.

## Controlled acceptance, when approved

Use two approved disposable accounts and a goodwill request. Record the served
commit, run cases 1 to 6, 10 and 11, verify real arrival on a phone, then cancel
or close every created request.
