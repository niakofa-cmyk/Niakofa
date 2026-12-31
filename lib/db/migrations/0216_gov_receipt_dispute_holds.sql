-- Sponsor money integrity 11(b): government-receipt dispute-hold parity.
-- PR #123's automatic dispute holds covered member pool contributions but
-- explicitly deferred government-budget receipts: a dispute webhook does
-- not carry the exact Balance Transaction breakdown their reversal
-- requires, so chargebacked sponsor money stayed counted as usable until
-- manual reconciliation — and allocations are gated on usable receipts,
-- so disputed funds could be committed and fronted.
--
-- Receipts now track the disputed net the same way they track the
-- refunded net: net_disputed_cents is set only from a Stripe-verified
-- dispute Balance Transaction breakdown (dispute_net_verified), and every
-- usable-receipt computation subtracts it alongside net_refunded_cents.
-- A won dispute clears both fields; a lost dispute leaves the hold final.
ALTER TABLE "government_budget_receipts"
  ADD COLUMN IF NOT EXISTS "net_disputed_cents" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "government_budget_receipts"
  ADD COLUMN IF NOT EXISTS "dispute_net_verified" boolean NOT NULL DEFAULT false;
