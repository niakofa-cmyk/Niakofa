import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "node:fs";
import {
  evaluatePayoutRelease,
  RELEASE_AUTO_AFTER_MS,
  RELEASE_ADMIN_CHECK_DEADLINE_MS,
  RELEASE_SILENCE_MAX_AMOUNT,
} from "../lib/payout-release-policy";

const COMPLETED = new Date("2026-12-30T12:00:00Z");
const hoursLater = (h: number) => new Date(COMPLETED.getTime() + h * 60 * 60 * 1000);

const base = {
  completedAt: COMPLETED,
  requesterConfirmedAt: null,
  arrivalEvidenceStatus: "verified",
  amount: 15,
  disputeOpen: false,
};

describe("evaluatePayoutRelease (payout P3 — adopted release policy)", () => {
  it("releases immediately on requester confirmation, even inside the window", () => {
    const r = evaluatePayoutRelease({ ...base, requesterConfirmedAt: hoursLater(1), now: hoursLater(1) });
    expect(r.decision).toBe("release_requester_confirmed");
    expect(r.releasable).toBe(true);
  });

  it("requester confirmation is the fallback for an unverified arrival verdict", () => {
    const r = evaluatePayoutRelease({
      ...base,
      arrivalEvidenceStatus: "unverified_too_far",
      requesterConfirmedAt: hoursLater(2),
      now: hoursLater(2),
    });
    expect(r.releasable).toBe(true);
    expect(r.decision).toBe("release_requester_confirmed");
  });

  it("holds an unverified arrival with no confirmation, even after 24h", () => {
    const r = evaluatePayoutRelease({ ...base, arrivalEvidenceStatus: "unverified_stale_fix", now: hoursLater(48) });
    expect(r.decision).toBe("hold_arrival_unverified");
    expect(r.releasable).toBe(false);
  });

  it("does not hold a legacy completion with no arrival verdict recorded", () => {
    const r = evaluatePayoutRelease({ ...base, arrivalEvidenceStatus: null, now: hoursLater(25) });
    expect(r.decision).toBe("release_auto_backstop");
    expect(r.releasable).toBe(true);
  });

  it("holds inside the 24h window and reports when the backstop fires", () => {
    const r = evaluatePayoutRelease({ ...base, now: hoursLater(3) });
    expect(r.decision).toBe("hold_pending_window");
    expect(r.releasable).toBe(false);
    expect(r.next_transition_at?.getTime()).toBe(COMPLETED.getTime() + RELEASE_AUTO_AFTER_MS);
  });

  it("auto-releases at exactly 24h at or below the silence threshold", () => {
    const atThreshold = evaluatePayoutRelease({ ...base, amount: RELEASE_SILENCE_MAX_AMOUNT, now: hoursLater(24) });
    expect(atThreshold.decision).toBe("release_auto_backstop");
    expect(atThreshold.releasable).toBe(true);
  });

  it("never releases above the silence threshold on silence alone — 72h is a check deadline, not a release", () => {
    const before = evaluatePayoutRelease({ ...base, amount: RELEASE_SILENCE_MAX_AMOUNT + 1, now: hoursLater(24) });
    expect(before.decision).toBe("hold_admin_check");
    expect(before.releasable).toBe(false);
    expect(before.next_transition_at?.getTime()).toBe(COMPLETED.getTime() + RELEASE_ADMIN_CHECK_DEADLINE_MS);
    const afterDeadline = evaluatePayoutRelease({ ...base, amount: 120, now: hoursLater(96) });
    expect(afterDeadline.decision).toBe("hold_admin_check");
    expect(afterDeadline.releasable).toBe(false);
  });

  it("an open dispute holds even a confirmed completion", () => {
    const r = evaluatePayoutRelease({ ...base, disputeOpen: true, requesterConfirmedAt: hoursLater(1), now: hoursLater(1) });
    expect(r.decision).toBe("hold_dispute_open");
    expect(r.releasable).toBe(false);
  });

  it("a missing completion timestamp is never releasable", () => {
    const r = evaluatePayoutRelease({ ...base, completedAt: null, now: hoursLater(100) });
    expect(r.releasable).toBe(false);
    expect(r.decision).toBe("hold_pending_window");
  });

  it("no dispute: releasable_amount is the full amount", () => {
    const r = evaluatePayoutRelease({ ...base, requesterConfirmedAt: hoursLater(1), now: hoursLater(1) });
    expect(r.releasable_amount).toBe(15);
  });
});

describe("evaluatePayoutRelease — amount-level dispute splitting", () => {
  it("a quantified dispute holds only its amount; confirmation releases the undisputed remainder", () => {
    const r = evaluatePayoutRelease({ ...base, amount: 25, disputedAmount: 10, requesterConfirmedAt: hoursLater(1), now: hoursLater(1) });
    expect(r.decision).toBe("release_partial_dispute");
    expect(r.releasable).toBe(true);
    expect(r.releasable_amount).toBe(15);
  });

  it("the backstop releases the undisputed remainder after 24h", () => {
    const r = evaluatePayoutRelease({ ...base, amount: 25, disputedAmount: 10, now: hoursLater(25) });
    expect(r.decision).toBe("release_partial_dispute");
    expect(r.releasable_amount).toBe(15);
  });

  it("the silence threshold applies to the undisputed portion, not the contested total", () => {
    // $40 total, $15 contested -> $25 undisputed is at/below the $30
    // threshold, so the backstop may release it on silence.
    const r = evaluatePayoutRelease({ ...base, amount: 40, disputedAmount: 15, now: hoursLater(25) });
    expect(r.decision).toBe("release_partial_dispute");
    expect(r.releasable_amount).toBe(25);
    // $40 total, $5 contested -> $35 undisputed stays admin-check held.
    const held = evaluatePayoutRelease({ ...base, amount: 40, disputedAmount: 5, now: hoursLater(25) });
    expect(held.decision).toBe("hold_admin_check");
    expect(held.releasable).toBe(false);
  });

  it("a dispute contesting the full amount holds everything", () => {
    const r = evaluatePayoutRelease({ ...base, amount: 25, disputedAmount: 25, requesterConfirmedAt: hoursLater(1), now: hoursLater(1) });
    expect(r.decision).toBe("hold_dispute_open");
    expect(r.releasable).toBe(false);
    expect(r.releasable_amount).toBe(0);
  });

  it("an unquantified open dispute (disputeOpen) holds everything even with a quantified sum present", () => {
    const r = evaluatePayoutRelease({ ...base, amount: 25, disputeOpen: true, disputedAmount: 5, requesterConfirmedAt: hoursLater(1), now: hoursLater(1) });
    expect(r.decision).toBe("hold_dispute_open");
    expect(r.releasable).toBe(false);
  });

  it("a quantified dispute does not release the remainder before the window or without confirmation", () => {
    const r = evaluatePayoutRelease({ ...base, amount: 25, disputedAmount: 10, now: hoursLater(3) });
    expect(r.decision).toBe("hold_pending_window");
    expect(r.releasable).toBe(false);
  });

  it("an unverified arrival still holds the undisputed remainder", () => {
    const r = evaluatePayoutRelease({ ...base, amount: 25, disputedAmount: 10, arrivalEvidenceStatus: "unverified_too_far", now: hoursLater(48) });
    expect(r.decision).toBe("hold_arrival_unverified");
    expect(r.releasable).toBe(false);
  });
});

describe("dispute-close release trigger (routes/disputes.ts)", () => {
  const src = readFileSync("src/routes/disputes.ts", "utf8");

  it("closing a dispute re-evaluates the payout release for the request", () => {
    expect(src).toContain("releaseImmediatePayoutIfReleasable(request)");
    expect(src).toContain('await import("./requests.js")');
  });

  it("filing a dispute accepts and stores a quantified disputed_amount", () => {
    expect(src).toContain("disputed_amount: parsed.data.disputed_amount ?? null");
    expect(src).toContain("Disputed amount exceeds the amount this request pays.");
  });
});

describe("release-policy wiring in routes/requests.ts (P3 slice 2)", () => {
  const src = readFileSync("src/routes/requests.ts", "utf8");

  it("the Stripe transfer is attempted only inside the release-gated helper", () => {
    expect(src.match(/executeHelperPayout\(/g)).toHaveLength(1);
    const attemptFn = src.slice(src.indexOf("async function attemptImmediateStripePayout"));
    expect(attemptFn.indexOf("executeHelperPayout(")).toBeGreaterThanOrEqual(0);
    expect(attemptFn.indexOf("executeHelperPayout(")).toBeLessThan(attemptFn.indexOf("async function releaseImmediatePayoutIfReleasable"));
  });

  it("completion defers the transfer through the release policy, never directly", () => {
    const completeRoute = src.slice(src.indexOf('"/requests/:id/complete"'), src.indexOf('"/requests/:id/confirm-completion"'));
    expect(completeRoute).toContain("releaseImmediatePayoutIfReleasable(request)");
    expect(completeRoute).not.toContain("attemptImmediateStripePayout");
  });

  it("requester confirmation triggers the deferred transfer attempt", () => {
    const confirmRoute = src.slice(src.indexOf('"/requests/:id/confirm-completion"'), src.indexOf('"/requests/:id/rate"'));
    expect(confirmRoute).toContain("releaseImmediatePayoutIfReleasable(updated)");
  });

  it("the release evaluation checks for an open dispute", () => {
    const gate = src.slice(src.indexOf("async function releaseImmediatePayoutIfReleasable"), src.indexOf('"/requests/:id/complete"'));
    expect(gate).toContain("getOpenDisputeHold(request.id)");
    expect(gate).toContain("evaluatePayoutRelease(");
  });

  it("the dispute hold counts under_review disputes as active, not just open", () => {
    const hold = src.slice(src.indexOf("async function getOpenDisputeHold"), src.indexOf("async function attemptImmediateStripePayout"));
    // The hold must use the shared active-status set (open + under_review,
    // also used by the wallet cashout hold) — an eq(status, "open")-only
    // query let auto-release pay out during admin dispute review.
    expect(hold).toContain("ACTIVE_DISPUTE_STATUSES");
    expect(hold).toContain("inArray(disputesTable.status");
    expect(hold).not.toContain('eq(disputesTable.status, "open")');
    expect(src).toContain('from "../lib/dispute-cashout-hold"');
  });

  it("amount-level splitting transfers only the undisputed tranche, idempotently", () => {
    const gate = src.slice(src.indexOf("async function releaseImmediatePayoutIfReleasable"), src.indexOf('"/requests/:id/complete"'));
    expect(gate).toContain("payoutOperationsTable");
    expect(gate).toContain("-tranche-${targetCents}");
    expect(gate).toContain("alreadyPaidCents");
    // An in-flight tranche blocks a second transfer rather than racing it.
    expect(gate).toContain('op.state === "claimed"');
  });

  it("the release-gated helper is exported for the auto-release worker", () => {
    expect(src).toContain("export async function releaseImmediatePayoutIfReleasable");
  });

  it("the release gate fails closed when its DB reads fail — never releases on an unknown dispute state", () => {
    const gate = src.slice(src.indexOf("async function releaseImmediatePayoutIfReleasable"), src.indexOf('"/requests/:id/complete"'));
    // The dispute-hold read is guarded: an error holds the payout
    // (early return before any evaluation/transfer), it does not
    // propagate as a crash or fall through as "no dispute".
    expect(gate).toContain("try {\n    hold = await getOpenDisputeHold(request.id);");
    expect(gate).toContain("dispute hold check failed (fail closed)");
    // The already-paid (payout operations) read is guarded the same
    // way: tranche math on an unreadable ledger must hold, not guess.
    expect(gate).toContain("payout operations check failed (fail closed)");
    // Both guards sit before the transfer helper is reached.
    expect(gate.indexOf("fail closed")).toBeLessThan(gate.indexOf("attemptImmediateStripePayout(request)"));
  });

  it("a release-attempt failure at completion never fails the committed completion", () => {
    const completeRoute = src.slice(src.indexOf('"/requests/:id/complete"'), src.indexOf('"/requests/:id/confirm-completion"'));
    expect(completeRoute).toContain("releaseImmediatePayoutIfReleasable(request).catch(");
    expect(completeRoute).toContain("Deferred payout release attempt failed after completion");
  });

  it("repeat confirmations replay the release attempt without moving the timestamp", () => {
    const confirmRoute = src.slice(src.indexOf('"/requests/:id/confirm-completion"'), src.indexOf('"/requests/:id/rate"'));
    // Already-confirmed path: replays the idempotent release attempt
    // (confirmed rows are outside the auto-release worker's scan, so
    // this is the only retry trigger if the first attempt failed).
    expect(confirmRoute).toContain("releaseImmediatePayoutIfReleasable(current)");
    // Raced-confirmation path: same replay once the winning row shows
    // its confirmation stamp.
    expect(confirmRoute).toContain("releaseImmediatePayoutIfReleasable(raced)");
    // The first-confirmation path still releases from the updated row.
    expect(confirmRoute).toContain("releaseImmediatePayoutIfReleasable(updated)");
  });
});

describe("24h auto-release worker wiring (P3 slice 3)", () => {
  const scheduler = readFileSync("src/lib/scheduler.ts", "utf8");
  const index = readFileSync("src/index.ts", "utf8");
  const worker = scheduler.slice(
    scheduler.indexOf("export async function processPayoutAutoReleases"),
    scheduler.indexOf("export function startPayoutAutoReleaseWorker"),
  );

  it("scans only unconfirmed completions past the 24h backstop", () => {
    expect(worker).toContain('eq(requestsTable.status, "completed")');
    expect(worker).toContain('eq(requestsTable.payment_type, "immediate")');
    expect(worker).toContain("isNull(requestsTable.requester_confirmed_at)");
    expect(worker).toContain("RELEASE_AUTO_AFTER_MS");
    expect(worker).toContain("lte(requestsTable.completed_at, cutoff)");
  });

  it("never scans above the silence threshold — silence cannot release big money", () => {
    expect(worker).toContain("lte(requestsTable.pay_it_forward_amount, RELEASE_SILENCE_MAX_AMOUNT)");
  });

  it("hands every candidate to the release-gated helper instead of transferring directly", () => {
    expect(worker).toContain("releaseImmediatePayoutIfReleasable(request)");
    expect(worker).not.toContain("executeHelperPayout");
    expect(worker).not.toContain("transfers.create");
  });

  it("only scans helpers who can actually be paid, in a bounded oldest-first batch", () => {
    expect(worker).toContain("eq(stripeAccountsTable.payouts_enabled, true)");
    expect(worker).toContain("orderBy(asc(requestsTable.completed_at))");
    expect(worker).toContain("PAYOUT_AUTO_RELEASE_BATCH");
  });

  it("pre-filters rows the policy would hold forever so they cannot starve the batch", () => {
    // Unverified arrival on an unconfirmed completion: hold_arrival_unverified
    // never clears with time, so the scan must not spend batch slots on it.
    expect(worker).toContain("NOT LIKE 'unverified%'");
    // A fully-holding active dispute (unquantified, or quantified amounts
    // covering the whole payout) holds everything until it resolves.
    expect(worker).toContain("ACTIVE_DISPUTE_STATUSES");
    expect(worker).toContain("disputesTable.disputed_amount");
    expect(worker).toContain("IS NULL");
    // Already paid in full: completed payout operations covering the
    // amount mean the release helper would transfer nothing.
    expect(worker).toContain("payoutOperationsTable");
    expect(worker).toContain("payoutOperationsTable.state");
    expect(worker).toContain("'completed'");
  });

  it("is started at boot and registered in the worker registry", () => {
    expect(scheduler).toContain("export function startPayoutAutoReleaseWorker");
    expect(index).toContain("startPayoutAutoReleaseWorker()");
    expect(index).toContain('workerStarted("payout-auto-release"');
  });
});
