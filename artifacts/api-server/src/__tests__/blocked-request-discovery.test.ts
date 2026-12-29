import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Blocked-pair request discovery guard. Claim/join are already barred for
 * blocked pairs; authenticated list/detail must not expose the other
 * side's name, avatar, description, or fuzzed location either.
 * Participants keep their own rows and admins keep oversight.
 */
describe("blocked-pair request discovery", () => {
  it("excludes blocked requesters/helpers from the list, participants exempt", async () => {
    const lib = await fs.readFile(new URL("../lib/user-blocks.ts", import.meta.url), "utf8");
    expect(lib).toContain("blockedRequestDiscoveryExclusion");
    // Participant exemption comes first so own rows are never hidden.
    expect(lib).toContain("${requesterIdColumn} = ${callerId} OR ${helperIdColumn} = ${callerId} OR NOT EXISTS");
    // Both block directions, against both requester and assigned helper.
    expect(lib).toContain("${directMessageBlocksTable.blocker_id} = ${callerId}");
    expect(lib).toContain("${directMessageBlocksTable.blocked_id} = ${callerId}");
    expect(lib).toContain("${directMessageBlocksTable.blocked_id} = ${helperIdColumn}");
    expect(lib).toContain("${directMessageBlocksTable.blocker_id} = ${helperIdColumn}");

    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    expect(route).toContain("if (!callerIsAdmin) {");
    expect(route).toContain("blockedRequestDiscoveryExclusion(");
  });

  it("404s detail for a blocked non-participant, participants/admins exempt", async () => {
    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const detail = route.slice(
      route.indexOf('router.get("/requests/:id"'),
      route.indexOf('router.patch("/requests/:id"'),
    );
    expect(detail).toContain("if (!hasFullAccess && (");
    expect(detail).toContain("isBlockedBetween(authenticatedUserId, request.requester_id)");
    expect(detail).toContain("isBlockedBetween(authenticatedUserId, request.helper_id)");
    expect(detail).toContain('return res.status(404).json({ error: "Not found" });');
  });
});
