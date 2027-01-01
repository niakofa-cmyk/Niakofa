import { readFileSync } from "node:fs";

const settlementLib = readFileSync(new URL("../lib/cancellation-settlement.ts", import.meta.url), "utf8");
const requestsRoute = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");

// §11 item 6 (money penalties removed server-side): cancellation money
// penalties are retired under the free mutual-aid model. The fee schedule
// used to sit behind CANCELLATION_FEES_ENABLED (default off; when off, a
// requester cancel refunded in full and the schedule was only recorded).
// The switch is now deleted: no environment setting can enable a
// cancellation fee, an arrival/no-show fee, or a partial-refund hold.
// Every new settlement is recorded "fees_disabled" with a full refund and
// no money movement beyond it; the resolve/dispute functions remain only
// to settle rows created before the retirement. This contract pins the
// removal so a money penalty can never be switched back on.
describe("cancellation money penalties retired contract (§11 item 6)", () => {
  it("no fee switch exists anywhere in the settlement lib or the requests route", () => {
    expect(settlementLib).not.toContain("CANCELLATION_FEES_ENABLED");
    expect(settlementLib).not.toContain("cancellationFeesEnabled");
    expect(requestsRoute).not.toContain("CANCELLATION_FEES_ENABLED");
    expect(requestsRoute).not.toContain("cancellationFeesEnabled");
  });

  it("new settlements are permanently fees-disabled", () => {
    expect(settlementLib).toContain("Money penalties are retired (§11 item 6)");
    expect(settlementLib).toContain("const enabled = false;");
    expect(settlementLib).toContain('"fees_disabled"');
  });

  it("the no-show route refuses money settlement with the retirement message", () => {
    expect(requestsRoute).toContain("No-show money settlement is retired");
    expect(requestsRoute).not.toContain("No-show settlement is not available yet.");
  });

  it("a helper cancel after work started no longer holds money for an administrator split", () => {
    expect(requestsRoute).not.toContain("Cancellation review opened");
    expect(requestsRoute).not.toContain("Submit completed-work evidence within 48 hours");
  });

  it("legacy resolution stays available for rows created before the retirement", () => {
    expect(settlementLib).toContain("Legacy rows only");
    expect(settlementLib).toContain("export async function resolveHeldSettlement");
    expect(settlementLib).toContain("export async function resolveCancellationDispute");
  });
});
