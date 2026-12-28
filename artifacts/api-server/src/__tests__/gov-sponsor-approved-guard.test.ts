import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const civicPath = new URL("../routes/civic.ts", import.meta.url);
const fundingPath = new URL("../routes/civic-funding.ts", import.meta.url);
const sponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);

// Sponsor approval is separate from account approval: an approved
// gov-sponsor kept giving its submitter full powers (posting civic
// needs/requests that bypass moderation, browsing all open county
// requests, creating funding budgets, Stripe payment intents, and
// allocations) even when their own account was pending, denied,
// suspended, or banned, because these routes mounted requireAuth only
// and the sponsor lookup matched submitted_by_user_id + sponsor
// approved. Civic-need browse/detail is the helper dispatch surface
// (claim/complete already require an approved account; detail exposes
// the need address), so it carries the same bar. Submitting a sponsor
// application and polling /gov-sponsors/mine stay open to pending
// accounts, like /businesses and /users/me.
describe("gov-sponsor approved-account guard", () => {
  it("requires an approved account for sponsor powers in civic routes", async () => {
    const src = await fs.readFile(civicPath, "utf8");
    const guarded = [
      /router\.post\("\/civic\/portal\/requests", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/portal\/requests", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/portal\/open-requests", requireAuth, requireApproved,/,
      /router\.post\("\/civic\/needs", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/needs", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/needs\/nearby", requireAuth, requireApproved,/,
      /router\.patch\("\/civic\/needs\/:id\/cancel", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/needs\/mine", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/needs\/:id", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/needs\/:id\/invoices", requireAuth, requireApproved,/,
    ];
    for (const pattern of guarded) {
      expect(src).toMatch(pattern);
    }
  });

  it("requires an approved account for every civic funding route", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    const guarded = [
      /router\.post\("\/civic\/funding\/receipts\/refresh", requireAuth, requireApproved,/,
      /router\.post\("\/civic\/funding\/budgets\/:id\/payment-intent", requireAuth, requireApproved,/,
      /router\.post\("\/civic\/funding\/receipts\/:id\/cancel", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/funding\/budgets", requireAuth, requireApproved,/,
      /router\.get\("\/civic\/funding\/report", requireAuth, requireApproved,/,
      /router\.post\("\/civic\/funding\/budgets", requireAuth, requireApproved,/,
      /router\.patch\("\/civic\/funding\/budgets\/:id\/close", requireAuth, requireApproved,/,
      /router\.post\("\/civic\/funding\/allocations", requireAuth, requireApproved,/,
    ];
    for (const pattern of guarded) {
      expect(src).toMatch(pattern);
    }
  });

  it("keeps sponsor application submission and status polling open to pending accounts", async () => {
    const src = await fs.readFile(sponsorsPath, "utf8");
    expect(src).toMatch(/router\.post\("\/gov-sponsors", requireAuth, generalApiLimiter,/);
    expect(src).toMatch(/router\.get\("\/gov-sponsors\/mine", requireAuth, async/);
  });
});
