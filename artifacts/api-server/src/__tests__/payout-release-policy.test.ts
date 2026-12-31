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
    expect(gate).toContain("hasOpenDispute(request.id)");
    expect(gate).toContain("evaluatePayoutRelease(");
  });
});
