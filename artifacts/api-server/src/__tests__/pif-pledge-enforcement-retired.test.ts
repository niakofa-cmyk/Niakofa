import { readFileSync, existsSync } from "node:fs";

const scheduler = readFileSync(new URL("../lib/scheduler.ts", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
const pledgeWorker = readFileSync(new URL("../workers/pledge-worker.ts", import.meta.url), "utf8");
const requestsRoute = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const poolLib = readFileSync(new URL("../lib/community-pool.ts", import.meta.url), "utf8");
const recurringRoute = readFileSync(new URL("../routes/recurring.ts", import.meta.url), "utf8");

// §11 item 3 (PIF conversion), slice 1: pledge/repayment ENFORCEMENT retires
// under the adopted free mutual-aid model. Pay It Forward carries no
// repayment obligation — paying it forward is done in kind, when the
// neighbor is able — so the machinery that chased and punished unpaid
// pledges is removed, not reworded:
//   - the pledge-default worker (marked pledges 'defaulted' after a grace
//     window, applied trust-score / goodwill-score penalties, and sent
//     "pledge defaulted" push + email), and
//   - the PIF repayment-nudge worker (2/14/60-day repayment reminders
//     citing the two-year lifecycle and trust-score rules).
// Standing is money-blind: an unpaid pledge must never move trust or
// goodwill. Historical pledge rows keep their recorded status; clearing
// test pledges stays an owner-gated production data step.
describe("PIF pledge enforcement retirement contract", () => {
  it("scheduler no longer defaults pledges or penalizes scores", () => {
    expect(scheduler).not.toContain("processPledgeDefaults");
    expect(scheduler).not.toContain("startPledgeDefaultWorker");
    expect(scheduler).not.toContain("PLEDGE_DEFAULT_DAYS");
    expect(scheduler).not.toContain('pledge_status: "defaulted"');
    expect(scheduler).not.toContain("pledge defaulted");
    expect(scheduler).not.toContain("trust score penalized");
  });

  it("scheduler no longer sends PIF repayment nudges", () => {
    expect(scheduler).not.toContain("processPifNudges");
    expect(scheduler).not.toContain("startPifNudgeWorker");
    expect(scheduler).not.toContain("PIF_NUDGE_WINDOWS");
    expect(scheduler).not.toContain("Pay It Forward — 2-Day Check-In");
    expect(scheduler).not.toContain("Pay It Forward — 2-Week Check-In");
    expect(scheduler).not.toContain("Pay It Forward — 2-Month Check-In");
  });

  it("server bootstrap neither registers nor starts the retired workers", () => {
    expect(index).not.toContain("startPledgeDefaultWorker");
    expect(index).not.toContain("startPifNudgeWorker");
    expect(index).not.toContain('"pledge-defaults"');
    expect(index).not.toContain('"pif-nudge"');
    expect(index).not.toContain("Pledge Default Sweeper");
    expect(index).not.toContain("PIF Nudge Scheduler");
  });

  it("pledge reconciliation worker carries no auto-default step", () => {
    expect(pledgeWorker).not.toContain('pledge_status: "defaulted"');
    expect(pledgeWorker).not.toContain("startPledgeDefaultWorker");
  });

  it("the retirement is documented where the workers used to live", () => {
    expect(scheduler).toContain("PIF pledge enforcement + repayment reminders RETIRED");
    expect(scheduler).toContain("money-blind");
  });

  // Slice 2: the scheduled-payment reminder path and the pledge worker's
  // own reminder path carried the same repayment framing ("contribution is
  // due", "the existing pledge lifecycle still applies", the two-year
  // repayment and trust-score lifecycle email). Both are retired — a
  // scheduled contribution is voluntary and is never reminded.
  it("scheduler no longer sends scheduled-payment reminders", () => {
    expect(scheduler).not.toContain("processScheduledReminders");
    expect(scheduler).not.toContain("startScheduledPaymentReminder");
    expect(scheduler).not.toContain("contribution is due");
    expect(scheduler).not.toContain("pledge lifecycle still applies");
    expect(scheduler).not.toContain("scheduled payment reminder worker started");
  });

  it("server bootstrap neither registers nor starts the payment reminder", () => {
    expect(index).not.toContain("startScheduledPaymentReminder");
    expect(index).not.toContain('"payment-reminder"');
    expect(index).not.toContain("Payment Reminder");
  });

  it("pledge reconciliation worker sends no repayment reminders", () => {
    expect(pledgeWorker).not.toContain("Repayment Reminder");
    expect(pledgeWorker).not.toContain("repayment reminder");
    expect(pledgeWorker).not.toContain("two-year repayment");
    expect(pledgeWorker).not.toContain("pledge lifecycle still applies");
    expect(pledgeWorker).not.toContain("consider marking forgiven");
    expect(pledgeWorker).not.toContain("long-outstanding");
    expect(pledgeWorker).not.toContain("sendPushToUser");
    expect(pledgeWorker).not.toContain("sendAlertEmail");
    expect(pledgeWorker).not.toContain("scheduledPaymentsTable");
  });

  it("pledge reconciliation worker keeps only the internal state sync", () => {
    expect(pledgeWorker).toContain("partially_repaid");
    expect(pledgeWorker).toContain("pending_contribution");
    expect(pledgeWorker).toContain("startPledgeWorker");
  });

  // Slice 3: posting a Pay It Forward request is never conditioned on
  // repayment. Design §4 retires "outstanding-front blocks" by name, and
  // the 5-unpaid-pledge soft cap told the requester to "pay any amount
  // ... to restore your posting ability" — a repayment condition on
  // posting. Both creation-time blocks are removed from POST /requests,
  // the outstanding-front gate is removed from the recurring fire path,
  // and the shared outstanding-front helper is deleted. (The fund-side
  // gates that then remained retired in slice 5 — see below.)
  it("request creation carries no repayment-conditioned posting block", () => {
    expect(requestsRoute).not.toContain("pif_outstanding_front");
    expect(requestsRoute).not.toContain("pif_pledge_cap_exceeded");
    expect(requestsRoute).not.toContain("restore your posting ability");
    expect(requestsRoute).not.toContain("fronts one request at a time per neighbor");
    expect(requestsRoute).not.toContain("pif-outstanding-front");
  });

  it("recurring fires carry no outstanding-front gate", () => {
    expect(recurringRoute).not.toContain("pif_outstanding_front");
    expect(recurringRoute).not.toContain("pif-outstanding-front");
    expect(recurringRoute).not.toContain("findOutstandingPifFront");
  });

  it("the outstanding-front helper module is gone", () => {
    expect(existsSync(new URL("../lib/pif-outstanding-front.ts", import.meta.url))).toBe(false);
  });

  it("the retirement is documented where the blocks used to live", () => {
    expect(requestsRoute).toContain("PIF posting blocks conditioned on repayment — RETIRED");
    expect(requestsRoute).toContain("money-blind");
  });
});

  // Slice 4: fronts -> cost coverage. Completing a Pay It Forward request
  // no longer fronts the pledge amount to the helper(s): no sponsor-first
  // waterfall plan, no split pool payout, no sponsored payment_transactions
  // row, no pool-front broadcast, and no "paid by the pool" push. Help is
  // never paid; the cost fund covers documented costs only, on receipt
  // approval. The split-front payer and waterfall planner are deleted;
  // the single-helper pool payer stays for the cancellation path and the
  // legacy pending-minimum backfill (their own items).
  it("completion no longer fronts the pledge to helpers", () => {
    expect(requestsRoute).not.toContain("payHelpersFromPool");
    expect(requestsRoute).not.toContain("planPifFront");
    expect(requestsRoute).not.toContain("pool_front_paid");
    expect(requestsRoute).not.toContain("Paid by the Community Pool");
    expect(requestsRoute).not.toContain("requester repayment replenishes the pool");
    expect(requestsRoute).toContain("fronts → cost coverage");
  });

  it("the split-front payer is gone from the pool lib", () => {
    expect(poolLib).not.toContain("export async function payHelpersFromPool");
    expect(poolLib).toContain("export async function payHelperFromPool");
  });

// Slice 5: the creation-time fund gates retire — waterfall -> settled
// cost-fund check. The per-request front cap, weekly pool-draw cap,
// health-band throttle and funded-reserve gate all sized a PIF request
// by the pledge amount the pool would front at completion; slice 4
// retired that front (cost coverage = documented costs on receipt
// approval), so the gates have nothing to bound. A neighbor's request
// is never blocked by the pool's balance or health.
describe("PIF creation-time fund gates retirement (slice 5)", () => {
  it("request creation carries no front-sizing fund gate", () => {
    expect(requestsRoute).not.toContain("pif_weekly_cap_exceeded");
    expect(requestsRoute).not.toContain("pif_pool_health_throttle");
    expect(requestsRoute).not.toContain("pif_pool_insufficient");
    expect(requestsRoute).not.toContain("checkPifReserve");
    expect(requestsRoute).not.toContain("evaluatePifWeeklyCap");
    expect(requestsRoute).not.toContain("evaluatePifFrontThrottle");
    expect(requestsRoute).not.toContain("withPifReserveLock");
  });

  it("recurring creation and fires carry no front-sizing fund gate", () => {
    expect(recurringRoute).not.toContain("pif_front_cap_exceeded");
    expect(recurringRoute).not.toContain("pif_weekly_cap_exceeded");
    expect(recurringRoute).not.toContain("pif_pool_health_throttle");
    expect(recurringRoute).not.toContain("checkPifReserve");
    expect(recurringRoute).not.toContain("skipPifGate");
    expect(recurringRoute).not.toContain("needsPifReserve");
  });

  it("the front-gate helper libs are deleted", () => {
    expect(existsSync(new URL("../lib/pif-weekly-cap.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../lib/pif-pool-health-throttle.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../lib/pool-reserve.ts", import.meta.url))).toBe(false);
  });
});
