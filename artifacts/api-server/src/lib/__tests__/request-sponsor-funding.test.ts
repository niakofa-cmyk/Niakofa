import { describe, it, expect } from "@jest/globals";
import { sumApprovedSponsorFunding } from "../request-sponsor-funding";

// Secured-funding stacking (payment redesign item 1): only APPROVED
// sponsor allocations are secured funds that may be advertised on a
// request. Amounts arrive as pg numeric strings; totals are per-request
// and rounded to cents.
describe("sumApprovedSponsorFunding", () => {
  it("sums approved allocations per request from numeric strings", () => {
    const totals = sumApprovedSponsorFunding([
      { request_id: 1, amount: "25.00", status: "approved" },
      { request_id: 1, amount: "10.50", status: "approved" },
      { request_id: 2, amount: 40, status: "approved" },
    ]);
    expect(totals.get(1)).toBe(35.5);
    expect(totals.get(2)).toBe(40);
  });

  it("excludes non-approved, non-positive, and non-finite rows", () => {
    const totals = sumApprovedSponsorFunding([
      { request_id: 1, amount: "25.00", status: "pending" },
      { request_id: 2, amount: "25.00", status: "revoked" },
      { request_id: 3, amount: "0", status: "approved" },
      { request_id: 4, amount: "-5", status: "approved" },
      { request_id: 5, amount: "not-a-number", status: "approved" },
    ]);
    expect(totals.size).toBe(0);
  });

  it("rounds the per-request total to cents", () => {
    const totals = sumApprovedSponsorFunding([
      { request_id: 1, amount: "10.005", status: "approved" },
      { request_id: 1, amount: "0.005", status: "approved" },
    ]);
    expect(totals.get(1)).toBe(10.01);
  });

  it("returns an empty map for no rows", () => {
    expect(sumApprovedSponsorFunding([]).size).toBe(0);
  });
});
