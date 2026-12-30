import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import { deriveCityFromCoords, formatResolvedCity } from "../lib/registration-location";

/**
 * Location-awareness L1 contract: both signup paths used to discard the
 * registration coordinates after community assignment (no lat/lng, no
 * city persisted), and the GPS ping never derived a city — so located
 * users stayed "City not listed" and city-less People viewers were
 * steered by a hardcoded pilot-city fallback.
 */
describe("formatResolvedCity", () => {
  it("formats city + state code in the stored profile format", () => {
    expect(formatResolvedCity({ city: "Fort Worth", state_short: "tx", state: "Texas" })).toBe("Fort Worth, TX");
    expect(formatResolvedCity({ city: " Dallas ", state_short: " TX ", state: "Texas" })).toBe("Dallas, TX");
  });

  it("falls back to the bare city and to null when unresolved", () => {
    expect(formatResolvedCity({ city: "Austin", state_short: null, state: "Texas" })).toBe("Austin");
    expect(formatResolvedCity({ city: null, state_short: "TX", state: "Texas" })).toBeNull();
    expect(formatResolvedCity({ city: "  ", state_short: "TX", state: "Texas" })).toBeNull();
    expect(formatResolvedCity(null)).toBeNull();
    expect(formatResolvedCity(undefined)).toBeNull();
  });
});

describe("deriveCityFromCoords", () => {
  it("returns null without coordinates instead of geocoding", async () => {
    await expect(deriveCityFromCoords(null, -97.33)).resolves.toBeNull();
    await expect(deriveCityFromCoords(32.75, undefined)).resolves.toBeNull();
    await expect(deriveCityFromCoords(Number.NaN, -97.33)).resolves.toBeNull();
  });
});

describe("registration / ping wiring", () => {
  it("email registration persists lat/lng, freshness, and the derived city", async () => {
    const route = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const register = route.slice(route.indexOf('router.post("/users/register"'), route.indexOf('router.post("/users/request-password-reset"'));
    expect(register).toContain("deriveCityFromCoords(lat, lng)");
    expect(register).toContain("location_updated_at: new Date()");
    expect(register).toContain("city: registrationCity");
  });

  it("Google registration persists lat/lng, freshness, and the derived city for new accounts", async () => {
    const route = await fs.readFile(new URL("../routes/google-auth.ts", import.meta.url), "utf8");
    expect(route).toContain("deriveCityFromCoords(freshLat, freshLng)");
    expect(route).toContain("location_updated_at: new Date()");
    expect(route).toContain("city: registrationCity");
  });

  it("the location ping derives and stores the city from the same fix", async () => {
    const route = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const ping = route.slice(route.indexOf('router.patch("/users/:id/location"'));
    expect(ping).toContain("deriveCityFromCoords(lat, lng)");
    expect(ping).toContain("cityUpdate");
  });

  it("L2: a geocoding failure in the ping keeps the existing community assignment", async () => {
    const route = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const ping = route.slice(route.indexOf('router.patch("/users/:id/location"'));
    // The catch branch (provider unavailable) must not write community_id at
    // all; the resolved branch writes the result only when it is a verified
    // community (non-null) — see the L2-residual test below.
    const catchBranch = ping.slice(ping.indexOf("} catch (err) {"), ping.indexOf("if (user.helper_mode_active)"));
    expect(catchBranch).toContain("keeping existing assignment");
    // No assignment write in the catch branch: neither a null clear nor any
    // `community_id:` set key (the explanatory comment may name the column).
    expect(catchBranch).not.toContain("community_id:");
    expect(catchBranch).not.toContain("community_id =");
    expect(ping).toContain("community_id: resolvedCommunityId");
  });

  it("L2 residual: a valid no-match on ping keeps the existing community assignment", async () => {
    const route = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const ping = route.slice(route.indexOf('router.patch("/users/:id/location"'));
    // The assignment write must be guarded by a verified (non-null)
    // resolution, and the guard must precede the write.
    expect(ping).toContain("resolvedCommunityId != null");
    expect(ping.indexOf("resolvedCommunityId != null")).toBeLessThan(
      ping.indexOf("community_id: resolvedCommunityId"),
    );
    // The no-match branch must not write community_id at all.
    const noMatchBranch = ping.slice(
      ping.indexOf("null-on-ping = keep-existing"),
      ping.indexOf("} catch (err) {"),
    );
    expect(noMatchBranch).not.toContain("community_id:");
    expect(noMatchBranch).not.toContain("community_id =");
  });

  it("the People directory browse is unscoped when the viewer has no city", async () => {
    const route = await fs.readFile(new URL("../routes/direct-messages.ts", import.meta.url), "utf8");
    const directory = route.slice(route.indexOf('router.get("/messages/direct/users"'), route.indexOf('router.get("/messages/direct/users/:id"'));
    expect(directory).not.toContain('if (query.length < 2 && !city) return res.json({ users: [] })');
  });
});
