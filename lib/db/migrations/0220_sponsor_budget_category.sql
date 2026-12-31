-- Sponsor generalization 11(e): sponsor-a-category budgets.
-- A budget may optionally be restricted to a single help category (a value
-- from the request category taxonomy in @workspace/trust-tiers). NULL means
-- the budget funds requests of any category, which is the behavior of every
-- existing budget, so no backfill is needed. Allocation creation rejects
-- requests outside a restricted budget's category; settlement is unchanged
-- because it draws only from allocations that already passed that guard,
-- so category money stays ring-fenced end-to-end.
ALTER TABLE "government_budgets"
  ADD COLUMN "category" text;
