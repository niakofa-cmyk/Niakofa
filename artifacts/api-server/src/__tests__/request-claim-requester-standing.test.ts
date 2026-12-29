import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const requestsPath = new URL("../routes/requests.ts", import.meta.url);

// Moderation flips the account, not the request row: a request posted while
// approved stays "open" after its requester is denied, suspended, or banned.
// Claim and help-chain join checked the helper's standing (requireApproved)
// and blocked pairs, but never the requester's — so a helper could still
// match with a banned requester and gain participant contact and matched
// location access. Exchange pickup already re-checks both accounts.
describe("request claim/join requester standing", () => {
  it("standing helper uses the approved-actor bar and fails closed", async () => {
    const src = await fs.readFile(requestsPath, "utf8");
    const helper = src.slice(src.indexOf("async function requesterStandingAllowsMatch"));
    const body = helper.slice(0, helper.indexOf("\n}\n"));
    expect(body).toMatch(/approval_status: usersTable\.approval_status/);
    expect(body).toMatch(/is_suspended: usersTable\.is_suspended/);
    expect(body).toMatch(/deletion_status: usersTable\.deletion_status/);
    expect(body).toMatch(/return isApprovedWsActor\(requester\)/);
    expect(body).toMatch(/catch \(err\)[\s\S]*return false;/);
  });

  it("claim bars a non-approved requester before pool/sensitive gates", async () => {
    const src = await fs.readFile(requestsPath, "utf8");
    const claim = src.slice(src.indexOf('router.post("/requests/:id/claim"'));
    const guard = claim.indexOf("requesterStandingAllowsMatch(existingFull.requester_id)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(claim.indexOf("resolveHelperClaimScope"));
    // Idempotent replay for the already-matched helper stays ahead of it.
    expect(claim.indexOf('existingFull?.status === "claimed"')).toBeLessThan(guard);
  });

  it("help-chain join bars a non-approved requester for new members", async () => {
    const src = await fs.readFile(requestsPath, "utf8");
    const join = src.slice(src.indexOf('router.post("/requests/:id/helpers/join"'));
    const guard = join.indexOf("requesterStandingAllowsMatch(request.requester_id)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(join.indexOf("requestHelpersTable)\n    .values"));
  });
});
