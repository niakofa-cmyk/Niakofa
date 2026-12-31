import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const sponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);
const adminPath = new URL(
  "../../../pay-it-forward/src/pages/admin.tsx",
  import.meta.url,
);

// Sponsor money integrity (2026-12-31 investigation, item 11a): the admin
// POST /gov-sponsors/:id/fund and /subsidize-pledge endpoints credited
// SPENDABLE pool money from a typed-in amount — no Stripe payment, no
// receipt, no external reference, no idempotency key that could fire.
// That bypassed the settled-only rule every other sponsor rail enforces
// (civic-funding receipts settle via signed webhook before counting as
// usable, and allocations are gated on settled receipts). Both endpoints
// are retired: sponsor money enters the pool ONLY through budgets +
// receipts. These contracts keep the unverified paths from returning.
describe("gov-sponsor unverified money paths retired", () => {
  it("registers no /fund or /subsidize-pledge route", async () => {
    const src = await fs.readFile(sponsorsPath, "utf8");
    expect(src).not.toMatch(/router\.post\(\s*"\/gov-sponsors\/:id\/fund"/);
    expect(src).not.toMatch(/router\.post\(\s*"\/gov-sponsors\/:id\/subsidize-pledge"/);
  });

  it("books no pool credit from the gov-sponsors routes at all", async () => {
    const src = await fs.readFile(sponsorsPath, "utf8");
    expect(src).not.toContain("recordPoolContribution");
    expect(src).not.toContain("communityPoolLedgerTable");
    expect(src).not.toContain("processPendingMinimums");
  });

  it("documents the verified-rail-only rule where the routes used to be", async () => {
    const src = await fs.readFile(sponsorsPath, "utf8");
    expect(src).toContain("civic-funding");
    expect(src).toMatch(/retired 2026-12-31/);
  });

  it("admin UI offers no manual fund-pool entry for sponsors", async () => {
    const src = await fs.readFile(adminPath, "utf8");
    expect(src).not.toContain("/fund`");
    expect(src).not.toContain("Fund Community Pool");
    expect(src).not.toContain("fundPool");
  });
});
