// Sponsor anchor status (item 11d, owner rule 2026-12-31): "anchor" is a
// COMPUTED status, never a stored flag and never conferred by approval
// alone. A sponsor is an anchor only while the settled, receipt-verified
// net across all of its government budget receipts is at or above the
// anchor threshold. Because the status is derived on every read from the
// receipts themselves, it is automatically reversible: a refund or a
// verified dispute hold that pulls the settled net back below the
// threshold removes anchor status on the next read — no admin action and
// no stale badge (panel guardrail adopted 2026-12-31: anchor status
// reversible on refund/dispute + minimum threshold; "settled" means the
// Stripe settlement is available, mirroring the usable-receipt rule the
// allocation gate already enforces).
//
// The default threshold is the fundraising package's anchor floor:
// anchor sponsors give $250–$500, so $250 is the minimum that earns the
// status. The bar is configurable from the admin panel's Configure area
// (lib/anchor-threshold reads system_settings); callers pass the
// configured value in, and this constant is the fallback default.

export const ANCHOR_THRESHOLD_CENTS = 25_000; // $250.00

export interface SponsorReceiptForAnchor {
  status: string;
  settlement_status: string;
  net_amount_cents: number;
  amount_refunded_cents: number;
  net_refunded_cents: number;
  refund_net_verified: boolean;
  net_disputed_cents: number;
  dispute_net_verified: boolean;
}

/**
 * Net cents from ONE receipt that count toward anchor status. Mirrors the
 * usable-receipt computation in routes/civic-funding.ts exactly: the
 * receipt must have succeeded (a full refund flips it out of this set),
 * its settlement must be available, and every adjustment against it must
 * be Stripe-verified — an unverified refund or dispute breakdown excludes
 * the receipt's net entirely rather than counting money that may not be
 * there. Verified refunds and dispute holds subtract from the net, so a
 * later refund/dispute reduces the sponsor's settled total.
 */
export function receiptSettledVerifiedNetCents(receipt: SponsorReceiptForAnchor): number {
  if (!["succeeded", "partially_refunded"].includes(receipt.status)) return 0;
  if (receipt.settlement_status !== "available") return 0;
  const adjustmentsVerified =
    (receipt.amount_refunded_cents === 0 || receipt.refund_net_verified)
    && (receipt.net_disputed_cents === 0 || receipt.dispute_net_verified);
  if (!adjustmentsVerified) return 0;
  return Math.max(
    0,
    receipt.net_amount_cents - receipt.net_refunded_cents - receipt.net_disputed_cents,
  );
}

/** Total settled, receipt-verified net cents across a sponsor's receipts. */
export function sponsorSettledVerifiedNetCents(
  receipts: readonly SponsorReceiptForAnchor[],
): number {
  return receipts.reduce((sum, receipt) => sum + receiptSettledVerifiedNetCents(receipt), 0);
}

export interface SponsorAnchorStatus {
  /** "anchor" once the settled verified net reaches the threshold. */
  anchor_status: "anchor" | "sponsor";
  is_anchor: boolean;
  settled_verified_cents: number;
  anchor_threshold_cents: number;
}

/**
 * Anchor status for one sponsor. Approval is identity vetting only: a
 * pending or rejected sponsor is never an anchor, however much a stray
 * receipt row claims, and an approved sponsor below the threshold is a
 * sponsor, not an anchor.
 */
export function computeSponsorAnchorStatus(
  approvalStatus: string,
  receipts: readonly SponsorReceiptForAnchor[],
  thresholdCents: number = ANCHOR_THRESHOLD_CENTS,
): SponsorAnchorStatus {
  const settled = sponsorSettledVerifiedNetCents(receipts);
  const isAnchor = approvalStatus === "approved" && settled >= thresholdCents;
  return {
    anchor_status: isAnchor ? "anchor" : "sponsor",
    is_anchor: isAnchor,
    settled_verified_cents: settled,
    anchor_threshold_cents: thresholdCents,
  };
}

/** Batch variant for list surfaces (admin queue): one entry per sponsor id. */
export function computeSponsorAnchorStatuses(
  sponsors: readonly { id: number; approval_status: string }[],
  receiptsBySponsor: ReadonlyMap<number, readonly SponsorReceiptForAnchor[]>,
  thresholdCents: number = ANCHOR_THRESHOLD_CENTS,
): Map<number, SponsorAnchorStatus> {
  const out = new Map<number, SponsorAnchorStatus>();
  for (const sponsor of sponsors) {
    out.set(
      sponsor.id,
      computeSponsorAnchorStatus(
        sponsor.approval_status,
        receiptsBySponsor.get(sponsor.id) ?? [],
        thresholdCents,
      ),
    );
  }
  return out;
}
