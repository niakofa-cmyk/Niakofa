import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const backgroundChecksPath = new URL("../routes/background-checks.ts", import.meta.url);
const verificationPath = new URL("../routes/verification.ts", import.meta.url);

// Both routes spend money on behalf of the caller: background-check
// initiate creates a billable Checkr candidate/invitation, and identity
// start creates a billable Stripe Identity session. They mounted
// requireAuth only, so a pending/denied account could repeatedly start
// paid checks even though both are optional sensitive-category clearance
// for approved helpers (helper application already requires approval).
describe("paid verification approved-account guard", () => {
  it("requires an approved account to initiate a background check", async () => {
    const src = await fs.readFile(backgroundChecksPath, "utf8");
    expect(src).toMatch(
      /router\.post\("\/background-checks\/initiate", authLimiter, requireAuth, requireApproved,/,
    );
  });

  it("requires an approved account to start identity verification", async () => {
    const src = await fs.readFile(verificationPath, "utf8");
    expect(src).toMatch(
      /router\.post\("\/verification\/identity\/start", requireAuth, requireApproved, requireOwnership\("user_id"\),/,
    );
  });
});
