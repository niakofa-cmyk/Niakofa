import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const schedulerPath = new URL("../lib/scheduler.ts", import.meta.url);
const exchangePath = new URL("../routes/community-exchange.ts", import.meta.url);

// Exchange browse mounts requireApproved, but the two discovery
// notification paths selected recipients by preference flags only: the
// weekly digest had no standing filter at all, and the immediate
// activity alert omitted approval_status. A pending, denied, suspended,
// banned, or pending-deletion account kept receiving nearby listing
// titles and neighborhoods it could not open in the app.
describe("exchange discovery notification recipient standing", () => {
  it("weekly digest recipients are approved, active, and not suspended/banned", async () => {
    const src = await fs.readFile(schedulerPath, "utf8");
    const digest = src.slice(src.indexOf("async function processExchangeDigest"));
    const recipients = digest.slice(0, digest.indexOf("for (const recipient of recipients)"));
    expect(recipients).toMatch(/eq\(userSettingsTable\.notif_exchange_digest, true\)/);
    expect(recipients).toMatch(/eq\(usersTable\.approval_status, "approved"\)/);
    expect(recipients).toMatch(/eq\(usersTable\.is_suspended, false\)/);
    expect(recipients).toMatch(/eq\(usersTable\.deletion_status, "active"\)/);
    expect(recipients).toMatch(/trust_score\} > -1/);
  });

  it("immediate activity alert candidates carry the same standing guard", async () => {
    const src = await fs.readFile(exchangePath, "utf8");
    const activity = src.slice(src.indexOf("async function notifyExchangeActivity"));
    const candidates = activity.slice(0, activity.indexOf("selectExchangeActivityRecipients(candidates"));
    expect(candidates).toMatch(/eq\(userSettingsTable\.notif_exchange_activity, true\)/);
    expect(candidates).toMatch(/eq\(usersTable\.approval_status, "approved"\)/);
    expect(candidates).toMatch(/eq\(usersTable\.is_suspended, false\)/);
    expect(candidates).toMatch(/eq\(usersTable\.deletion_status, "active"\)/);
    expect(candidates).toMatch(/trust_score\} > -1/);
  });
});
