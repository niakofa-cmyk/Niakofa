-- PIF waterfall (adopted 2026-12-30): sponsors FIRST, pool SECOND.
-- Until now a Pay It Forward completion fronted the FULL pledge from the
-- pool's unrestricted balance, even when an approved government sponsor
-- allocation already stood behind the exact request — sponsor money sat
-- ring-fenced in its budget reserve while the pool's general funds took
-- the whole hit, the reverse of the adopted waterfall order.
--
-- The settlement now writes one helper_front ledger row per funding leg:
-- one row per sponsor budget that covers part of the pledge (tagged with
-- that government_budget_id, drawing the budget reserve down) plus at
-- most one untagged row for the pool's remainder. The 0024 guard
-- (one helper_front row per request) would reject the second leg, so it
-- is replaced with one helper_front row per (request, budget bucket):
-- the untagged pool leg uses bucket 0 (budget ids are serials >= 1), so
-- a request can still never be fronted twice from the same leg, and any
-- exact repeat of a leg still violates the unique index and aborts.
DROP INDEX IF EXISTS "uq_pool_ledger_front_per_request";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_pool_ledger_front_per_request_budget"
  ON "community_pool_ledger" ("request_id", COALESCE("government_budget_id", 0))
  WHERE "entry_type" = 'helper_front';
