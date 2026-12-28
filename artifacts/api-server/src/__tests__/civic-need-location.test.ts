import { describe, expect, it } from "@jest/globals";
import { roundCoordinate, serializeCivicNeedLocation } from "../lib/civic-need-location";

const need = {
  id: 7, lat: 32.755512, lng: -97.330765, address: "100 Main St",
  posted_by_user_id: 1, claimed_by_user_id: 2,
};

describe("civic need location privacy", () => {
  it("coarsens coords and strips address/poster for other approved users", () => {
    const out = serializeCivicNeedLocation(need, 3);
    expect(out.lat).toBe(32.76);
    expect(out.lng).toBe(-97.33);
    expect(out.address).toBeNull();
    expect(out).not.toHaveProperty("posted_by_user_id");
  });
  it("keeps exact location for poster and claimant only", () => {
    expect(serializeCivicNeedLocation(need, 1).address).toBe("100 Main St");
    expect(serializeCivicNeedLocation(need, 2).lat).toBe(32.755512);
  });
  it("roundCoordinate handles null", () => {
    expect(roundCoordinate(null)).toBeNull();
  });
});
