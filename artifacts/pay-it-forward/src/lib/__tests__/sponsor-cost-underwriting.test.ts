import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §6 / build order §11 item 5 slice 1 (adopted
// 2026-12-31; Fund Governance Policy v1.0 adopted 2027-01-01): sponsors
// are COST UNDERWRITERS of the Pay It Forward Fund — they fund the
// documented costs of helping (groceries, gas, supplies) by category or
// community, never payment to an individual for a job. Helpers are
// volunteers and are never paid. The sponsor-facing surfaces (apply
// page + civic portal) must carry that framing and must not revive the
// paid-model language they replaced: the pool "fronting payment to
// helpers", a commitment implying a later "helper transfer", or the
// retired wage-minimum settings. Recognition is unchanged (permission
// + settled funding only) and budget/commitment mechanics are untouched.
const applyPage = readFileSync(
  new URL("../../pages/gov-sponsor-apply.tsx", import.meta.url),
  "utf8",
);
const civicPortal = readFileSync(
  new URL("../../pages/civic-portal.tsx", import.meta.url),
  "utf8",
);

describe("sponsor reframing — cost underwriting (§11 item 5 slice 1)", () => {
  it("apply page frames sponsors as underwriters of the cost fund", () => {
    expect(applyPage).toContain("Pay It Forward Fund");
    expect(applyPage).toContain("underwrite the documented costs of helping");
    expect(applyPage).toContain("never pays an individual for a job");
  });

  it("apply page no longer says the fund fronts payment to helpers", () => {
    expect(applyPage).not.toContain("fronts payment to");
    expect(applyPage).not.toContain("payment timing");
  });

  it("apply page keeps recognition permission + settled-only", () => {
    expect(applyPage).toContain("recognized publicly only with their permission");
    expect(applyPage).toContain("funding has settled");
  });

  it("civic portal frames its workspace as cost underwriting", () => {
    expect(civicPortal).toContain("Cost underwriting");
    expect(civicPortal).toContain("underwrite costs by category or community");
    expect(civicPortal).toContain("Underwrites only:");
  });

  it("civic portal commitments carry no helper-transfer framing", () => {
    expect(civicPortal).not.toContain("any helper transfer is shown separately");
    expect(civicPortal).not.toContain("No helper transfer occurs");
    expect(civicPortal).toContain("sponsor money never pays a helper");
    expect(civicPortal).toContain("sponsor funds never pay a helper");
  });

  it("civic portal no longer advertises retired wage-minimum settings", () => {
    expect(civicPortal).not.toContain("Wage minimums");
  });
});
