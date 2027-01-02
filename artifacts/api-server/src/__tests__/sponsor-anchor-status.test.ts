import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  ANCHOR_THRESHOLD_CENTS,
  computeSponsorAnchorStatus,
  computeSponsorAnchorStatuses,
  receiptSettledVerifiedNetCents,
  sponsorSettledVerifiedNetCents,
  type SponsorReceiptForAnchor,
} from "../lib/sponsor-anchor";

const fundingPath = new URL("../routes/civic-funding.ts", import.meta.url);
const govSponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);

function receipt(overrides: Partial<SponsorReceiptForAnchor> = {}): SponsorReceiptForAnchor {
  return {
    status: "succeeded",
    settlement_status: "available",
    net_amount_cents: 30_000,
    amount_refunded_cents: 0,
    net_refunded_cents: 0,
    refund_net_verified: false,
    net_disputed_cents: 0,
    dispute_net_verified: false,
    ...overrides,
  };
}

// Sponsor generalization 11(d): anchor is a COMPUTED status — settled,
// receipt-verified funds at or above the $250 threshold, derived on read
// so refunds/disputes revoke it automatically. Approval alone is never
// anchor; no money logic changes.
describe("sponsor anchor status (11d)", () => {
  it("threshold is the package anchor floor of $250", () => {
    expect(ANCHOR_THRESHOLD_CENTS).toBe(25_000);
  });

  it("a settled available receipt counts its full net", () => {
    expect(receiptSettledVerifiedNetCents(receipt())).toBe(30_000);
  });

  it("pending settlement and non-succeeded receipts count nothing", () => {
    expect(receiptSettledVerifiedNetCents(receipt({ settlement_status: "pending" }))).toBe(0);
    expect(receiptSettledVerifiedNetCents(receipt({ status: "pending" }))).toBe(0);
    expect(receiptSettledVerifiedNetCents(receipt({ status: "refunded" }))).toBe(0);
    expect(receiptSettledVerifiedNetCents(receipt({ status: "creating" }))).toBe(0);
  });

  it("unverified refund or dispute adjustments exclude the receipt entirely", () => {
    expect(receiptSettledVerifiedNetCents(receipt({
      amount_refunded_cents: 5_000,
      net_refunded_cents: 4_800,
      refund_net_verified: false,
    }))).toBe(0);
    expect(receiptSettledVerifiedNetCents(receipt({
      net_disputed_cents: 5_000,
      dispute_net_verified: false,
    }))).toBe(0);
  });

  it("verified refunds and dispute holds subtract from the net", () => {
    expect(receiptSettledVerifiedNetCents(receipt({
      status: "partially_refunded",
      amount_refunded_cents: 5_000,
      net_refunded_cents: 4_800,
      refund_net_verified: true,
    }))).toBe(25_200);
    expect(receiptSettledVerifiedNetCents(receipt({
      net_disputed_cents: 10_000,
      dispute_net_verified: true,
    }))).toBe(20_000);
    // Net never goes negative.
    expect(receiptSettledVerifiedNetCents(receipt({
      net_amount_cents: 1_000,
      net_disputed_cents: 5_000,
      dispute_net_verified: true,
    }))).toBe(0);
  });

  it("anchor requires approval AND the settled threshold", () => {
    const atThreshold = computeSponsorAnchorStatus("approved", [receipt({ net_amount_cents: 25_000 })]);
    expect(atThreshold.is_anchor).toBe(true);
    expect(atThreshold.anchor_status).toBe("anchor");

    const below = computeSponsorAnchorStatus("approved", [receipt({ net_amount_cents: 24_999 })]);
    expect(below.is_anchor).toBe(false);
    expect(below.anchor_status).toBe("sponsor");
    expect(below.settled_verified_cents).toBe(24_999);

    const unapproved = computeSponsorAnchorStatus("pending", [receipt()]);
    expect(unapproved.is_anchor).toBe(false);
    const rejected = computeSponsorAnchorStatus("rejected", [receipt()]);
    expect(rejected.is_anchor).toBe(false);
  });

  it("receipts sum across budgets, and a later refund revokes anchor", () => {
    const two = [receipt({ net_amount_cents: 15_000 }), receipt({ net_amount_cents: 15_000 })];
    expect(sponsorSettledVerifiedNetCents(two)).toBe(30_000);
    expect(computeSponsorAnchorStatus("approved", two).is_anchor).toBe(true);

    const afterRefund = [
      receipt({
        status: "partially_refunded",
        net_amount_cents: 15_000,
        amount_refunded_cents: 10_000,
        net_refunded_cents: 9_700,
        refund_net_verified: true,
      }),
      receipt({ net_amount_cents: 15_000 }),
    ];
    const status = computeSponsorAnchorStatus("approved", afterRefund);
    expect(status.settled_verified_cents).toBe(20_300);
    expect(status.is_anchor).toBe(false);
  });

  it("batch computation covers sponsors with no receipts", () => {
    const statuses = computeSponsorAnchorStatuses(
      [
        { id: 1, approval_status: "approved" },
        { id: 2, approval_status: "approved" },
      ],
      new Map([[1, [receipt()]]]),
    );
    expect(statuses.get(1)?.is_anchor).toBe(true);
    expect(statuses.get(2)?.settled_verified_cents).toBe(0);
    expect(statuses.get(2)?.is_anchor).toBe(false);
  });

  it("funding report summary carries the computed anchor fields", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).toContain('from "../lib/sponsor-anchor"');
    expect(src).toContain('computeSponsorAnchorStatus("approved", receiptRows, await getAnchorThresholdCents())');
    expect(src).toContain("anchor_status: anchor.anchor_status");
    expect(src).toContain("settled_verified_amount: dollars(anchor.settled_verified_cents)");
  });

  it("sponsor list reads (mine + admin) attach anchor fields from receipts", async () => {
    const src = await fs.readFile(govSponsorsPath, "utf8");
    expect(src).toContain("anchorStatusesForSponsors");
    expect(src).toContain("computeSponsorAnchorStatuses");
    expect(src).toContain("governmentBudgetReceiptsTable.government_sponsor_id");
    expect(src).toContain("settled_verified_amount");
    // Both list handlers use the batch helper.
    expect(src.match(/anchorStatusesForSponsors\(rows\)/g)).toHaveLength(2);
  });
});
