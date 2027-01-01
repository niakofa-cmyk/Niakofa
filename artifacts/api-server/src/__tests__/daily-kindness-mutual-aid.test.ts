import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../workers/daily-kindness-worker.ts", import.meta.url), "utf8");

// §11 item 2.6 remainder: the Daily Kindness "Good Morning" push used to
// project a helper's earnings for the day ("up to $X available nearby")
// from nearby immediate-pay pledge amounts. Under the adopted free
// mutual-aid model helping is never paid and helper-facing alerts hide
// dollar amounts, so the projection is gone end to end — the worker no
// longer even reads payment_type / pledge_amount for this notification.
describe("daily-kindness worker mutual-aid contract", () => {
  it("never projects earnings or carries a dollar amount", () => {
    expect(worker).not.toContain("projectedEarnings");
    expect(worker).not.toContain("earningsHint");
    expect(worker).not.toContain("available nearby");
    expect(worker).not.toContain("Project earnings");
    expect(worker).not.toContain("projected earnings");
  });

  it("does not read payment fields for the notification", () => {
    expect(worker).not.toContain("pledge_amount");
    expect(worker).not.toContain("payment_type");
  });

  it("still invites help with the nearby-neighbor count only", () => {
    expect(worker).toContain("need help near you. Ready to make someone's day?");
    expect(worker).toContain('notifType: "nearby_requests"');
  });
});
