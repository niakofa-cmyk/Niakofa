-- Sponsor money integrity 11(c), slice 2: non-government budget semantics.
-- A business, faith group, or individual sponsor has no appropriation —
-- their budget is identified by its name (the campaign/purpose name).
-- Appropriation reference becomes optional at the storage layer; the API
-- still requires it for government sponsors, whose budgets document public
-- spending authority. Existing rows keep their references untouched.
--
-- The unique index on (sponsor, fiscal year, appropriation_reference) is
-- unchanged: Postgres treats NULL references as distinct, so reference-less
-- non-government budgets never collide with each other or with referenced
-- budgets.
ALTER TABLE "government_budgets"
  ALTER COLUMN "appropriation_reference" DROP NOT NULL;
