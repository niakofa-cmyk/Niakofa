import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import { decideVerifiedCommunityAssignment } from "../lib/community-pool";

/**
 * Privacy red-team HIGH: PUT /users/me/community was an unverified
 * pool-picker — any authenticated user could set their community to any
 * existing county (moving which Community Pool backs their requests) and
 * null cleared the assignment, defeating the location-derived assignment
 * from registration / the GPS ping. The endpoint now applies an assignment
 * only when it equals the community the server resolves from the member's
 * own stored coordinates, and clearing is not a client operation.
 */
describe("decideVerifiedCommunityAssignment", () => {
  it("accepts only the server-resolved community", () => {
    expect(decideVerifiedCommunityAssignment({ requestedCommunityId: 7, resolvedCommunityId: 7, hasStoredLocation: true })).toEqual({ ok: true });
  });

  it("rejects an arbitrary community pick", () => {
    expect(decideVerifiedCommunityAssignment({ requestedCommunityId: 99, resolvedCommunityId: 7, hasStoredLocation: true }))
      .toEqual({ ok: false, reason: "community_mismatch" });
  });

  it("rejects clearing the assignment", () => {
    expect(decideVerifiedCommunityAssignment({ requestedCommunityId: null, resolvedCommunityId: 7, hasStoredLocation: true }))
      .toEqual({ ok: false, reason: "clear_not_allowed" });
    expect(decideVerifiedCommunityAssignment({ requestedCommunityId: undefined, resolvedCommunityId: 7, hasStoredLocation: true }))
      .toEqual({ ok: false, reason: "clear_not_allowed" });
  });

  it("rejects when there is no stored location to verify against", () => {
    expect(decideVerifiedCommunityAssignment({ requestedCommunityId: 7, resolvedCommunityId: null, hasStoredLocation: false }))
      .toEqual({ ok: false, reason: "location_unverified" });
  });

  it("rejects when the stored location resolves to no community", () => {
    expect(decideVerifiedCommunityAssignment({ requestedCommunityId: 7, resolvedCommunityId: null, hasStoredLocation: true }))
      .toEqual({ ok: false, reason: "location_unverified" });
  });
});

describe("PUT /users/me/community wiring", () => {
  it("verifies against the server resolution before writing, and never writes the raw client value or a clear", async () => {
    const route = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const handler = route.slice(route.indexOf('router.put("/users/me/community"'), route.indexOf("// Account deletion is an anonymization workflow"));
    expect(handler).toContain("resolveCommunityFromFreshLocation");
    expect(handler).toContain("decideVerifiedCommunityAssignment");
    expect(handler).toContain("community_id: resolvedCommunityId");
    expect(handler).not.toContain("community_id: community_id ?? null");
    expect(handler).not.toContain(".set({ community_id: community_id");
    // Verification precedes the write.
    expect(handler.indexOf("decideVerifiedCommunityAssignment")).toBeLessThan(handler.indexOf("community_id: resolvedCommunityId"));
    // Geocoding failure fails closed instead of applying the pick.
    expect(handler).toContain("keeping existing assignment");
    expect(handler).toContain("503");
  });
});
