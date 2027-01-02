import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Hardening remainder (owner-approved queue 2027-01-02, item 1a):
 * GET /requests/nearby must not answer signed-out. It previously served
 * open requests — titles, descriptions, requester names/avatars, fuzzed
 * locations, and a money amount — to anyone with a lat/lng pair, which
 * let an unauthenticated caller enumerate who needs help and roughly
 * where they live. The feed now requires sign-in + approved status, like
 * every other discovery surface, and its serializer carries no money
 * amount (under the free mutual-aid model requests carry no amounts).
 */
describe("nearby requests auth gate", () => {
  it("mounts requireAuth + requireApproved on GET /requests/nearby", async () => {
    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    expect(route).toContain(
      'router.get("/requests/nearby", requireAuth, requireApproved, async (req, res) => {',
    );
  });

  it("keeps the nearby serializer free of money amounts and account labels", async () => {
    const lib = await fs.readFile(new URL("../lib/request-nearby-public.ts", import.meta.url), "utf8");
    const nearbyFn = lib.slice(
      lib.indexOf("export function toPublicNearbyRequest"),
      lib.indexOf("Allowlist serializer for authenticated"),
    );
    expect(nearbyFn).not.toContain("pay_it_forward_amount");
    expect(nearbyFn).not.toContain("pledge");
    expect(nearbyFn).not.toContain("labels");
  });
});
