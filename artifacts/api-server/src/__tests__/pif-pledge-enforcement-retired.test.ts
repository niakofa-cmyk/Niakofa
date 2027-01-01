import { readFileSync } from "node:fs";

const scheduler = readFileSync(new URL("../lib/scheduler.ts", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
const pledgeWorker = readFileSync(new URL("../workers/pledge-worker.ts", import.meta.url), "utf8");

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
    expect(scheduler).toContain("PIF pledge enforcement RETIRED");
    expect(scheduler).toContain("money-blind");
  });
});
