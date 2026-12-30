import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Requester-standing discovery guard. A request stays "open" when its
 * requester is later denied, suspended, banned, or queued for deletion;
 * claim/join already re-check requester standing and bar the match, so
 * the discovery reads (list, nearby, detail) must not advertise the
 * request — title, description, requester name/avatar, fuzzed location —
 * to non-participants either. Participants keep their rows and admins
 * keep oversight.
 */
describe("requester-standing request discovery", () => {
  it("defines one standing condition mirroring the approved-actor bar", async () => {
    const lib = await fs.readFile(new URL("../lib/request-discovery-standing.ts", import.meta.url), "utf8");
    expect(lib).toContain("discoverableRequesterCondition");
    expect(lib).toContain("${usersTable.approval_status} = 'approved'");
    expect(lib).toContain("${usersTable.is_suspended} = false");
    expect(lib).toContain("${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1");
    expect(lib).toContain("${usersTable.deletion_status} IS NULL OR ${usersTable.deletion_status} = 'active'");
  });

  it("filters the authenticated list in discovery scope, participants exempt", async () => {
    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const list = route.slice(
      route.indexOf('router.get("/requests", requireAuth'),
      route.indexOf('router.get("/requests/:id"'),
    );
    expect(list).toContain('listScope === "discovery"');
    // Participant exemption comes alongside the standing condition so
    // a requester/helper never loses their own row.
    expect(list).toContain("discoverableRequesterCondition(requestsTable.requester_id)");
    const standingBlock = list.slice(list.indexOf("discoverableRequesterCondition(requestsTable.requester_id)") - 400);
    expect(standingBlock).toContain("eq(requestsTable.requester_id, callerId)");
    expect(standingBlock).toContain("eq(requestsTable.helper_id, callerId)");
  });

  it("filters the public nearby feed in both the PostGIS and fallback paths", async () => {
    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const nearby = route.slice(
      route.indexOf('router.get("/requests/nearby"'),
      route.indexOf('router.get("/requests", requireAuth'),
    );
    // Raw PostGIS path: inline EXISTS mirroring the lib condition.
    expect(nearby).toContain("AND u.approval_status = 'approved'");
    expect(nearby).toContain("AND u.is_suspended = false");
    expect(nearby).toContain("(u.trust_score IS NULL OR u.trust_score > -1)");
    expect(nearby).toContain("(u.deletion_status IS NULL OR u.deletion_status = 'active')");
    // Haversine fallback: the shared drizzle condition.
    expect(nearby).toContain("discoverableRequesterCondition(requestsTable.requester_id)");
  });

  it("404s detail for non-participants when the requester lost standing", async () => {
    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const detail = route.slice(
      route.indexOf('router.get("/requests/:id"'),
      route.indexOf('router.patch("/requests/:id"'),
    );
    expect(detail).toContain("if (!hasFullAccess && !(await requesterStandingAllowsMatch(request.requester_id)))");
    expect(detail).toContain('return res.status(404).json({ error: "Not found" });');
  });
});
