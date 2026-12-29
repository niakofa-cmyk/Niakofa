import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Blocked-pair civic discovery guard. Claiming a civic need already bars a
 * blocked pair (poster and sponsor account), and request discovery already
 * hides blocked requesters/helpers — but the civic browse/nearby lists and
 * the sponsor portal's open-requests browse still exposed titles,
 * descriptions, sponsor entity, and coarse coordinates to the blocked
 * counterpart. Participants (poster, sponsor account, claimer) keep rows.
 */
describe("blocked-pair civic discovery", () => {
  it("excludes blocked posters/sponsors from civic need lists, participants exempt", async () => {
    const lib = await fs.readFile(new URL("../lib/user-blocks.ts", import.meta.url), "utf8");
    expect(lib).toContain("export function blockedCivicNeedExclusion");
    // Participant exemption comes first so own/claimed rows are never hidden.
    expect(lib).toContain(
      "${postedByIdColumn} = ${callerId} OR ${sponsorUserIdColumn} = ${callerId} OR ${claimedByIdColumn} = ${callerId} OR NOT EXISTS",
    );
    // Both block directions, against both poster and sponsor account.
    expect(lib).toContain("${directMessageBlocksTable.blocked_id} = ${sponsorUserIdColumn}");
    expect(lib).toContain("${directMessageBlocksTable.blocker_id} = ${sponsorUserIdColumn}");

    const civic = await fs.readFile(new URL("../routes/civic.ts", import.meta.url), "utf8");
    // Browse list and nearby dispatch list both apply the exclusion.
    expect(civic.match(/blockedCivicNeedExclusion\(/g)).toHaveLength(2);
    expect(civic).toContain("civicNeedsTable.posted_by_user_id");
    expect(civic).toContain("governmentSponsorsTable.submitted_by_user_id");
    expect(civic).toContain("civicNeedsTable.claimed_by_user_id");
  });

  it("hides civic need detail by ID from a blocked counterpart, participants exempt", async () => {
    const civic = await fs.readFile(new URL("../routes/civic.ts", import.meta.url), "utf8");
    const detail = civic.slice(
      civic.indexOf('router.get("/civic/needs/:id"'),
      civic.indexOf('router.get("/civic/needs/:id/invoices"'),
    );
    // Sponsor account is selected for the check but stripped from the body.
    expect(detail).toContain("sponsor_user_id: governmentSponsorsTable.submitted_by_user_id");
    expect(detail).toContain("const { sponsor_user_id, ...publicNeed } = need;");
    // Poster, sponsor account, and claimer keep access (list semantics).
    expect(detail).toContain("need.posted_by_user_id === viewerId");
    expect(detail).toContain("sponsor_user_id === viewerId");
    expect(detail).toContain("need.claimed_by_user_id === viewerId");
    // Both counterparties checked, same 404 as a missing need, before serialize.
    expect(detail).toContain("isBlockedBetween(viewerId, need.posted_by_user_id)");
    expect(detail).toContain("isBlockedBetween(viewerId, sponsor_user_id)");
    expect(detail.indexOf("isBlockedBetween")).toBeLessThan(detail.indexOf("serializeCivicNeedLocation"));
  });

  it("excludes blocked requesters/helpers from the sponsor open-requests browse", async () => {
    const civic = await fs.readFile(new URL("../routes/civic.ts", import.meta.url), "utf8");
    const openRequests = civic.slice(
      civic.indexOf('router.get("/civic/portal/open-requests"'),
      civic.indexOf('router.post("/civic/needs"'),
    );
    expect(openRequests).toContain(
      "blockedRequestDiscoveryExclusion(userId, requestsTable.requester_id, requestsTable.helper_id)",
    );
    // Exclusion is part of the query conditions, before rows are selected.
    expect(openRequests.indexOf("blockedRequestDiscoveryExclusion"))
      .toBeLessThan(openRequests.indexOf("const rows = await db"));
  });
});
