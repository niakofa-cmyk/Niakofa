import { describe, it, expect } from "@jest/globals";
import {
  evaluateArrivalEvidence,
  ARRIVAL_RADIUS_M,
} from "../lib/arrival-gate";

// Destination: a point in Fort Worth, TX.
const DEST = { lat: 32.7555, lng: -97.3308 };
const NOW = new Date("2026-12-30T12:00:00Z");
const fresh = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000);
// ~55 m north of the destination.
const NEAR = { lat: 32.756, lng: -97.3308 };
// ~1.1 km north of the destination.
const FAR = { lat: 32.7655, lng: -97.3308 };

describe("evaluateArrivalEvidence (payout P1 arrival gate)", () => {
  it("verifies a fresh fix at the destination", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: DEST.lat, lng: DEST.lng, updatedAt: fresh(30) },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("verified");
    expect(ev.distance_m).toBe(0);
    expect(ev.fix_age_seconds).toBe(30);
  });

  it("verifies a fresh fix within the arrival radius", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: NEAR.lat, lng: NEAR.lng, updatedAt: fresh(120), accuracyMeters: 20 },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("verified");
    expect(ev.distance_m).toBeLessThanOrEqual(ARRIVAL_RADIUS_M);
  });

  it("flags a missing fix as unverified_no_fix", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: null, lng: null, updatedAt: null },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("unverified_no_fix");
    expect(ev.distance_m).toBeNull();
  });

  it("flags a fix older than 5 minutes as unverified_stale_fix", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: DEST.lat, lng: DEST.lng, updatedAt: fresh(301) },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("unverified_stale_fix");
  });

  it("accepts a fix exactly 5 minutes old", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: DEST.lat, lng: DEST.lng, updatedAt: fresh(300) },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("verified");
  });

  it("flags a fix far in the future (clock skew beyond tolerance) as stale", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: DEST.lat, lng: DEST.lng, updatedAt: new Date(NOW.getTime() + 5 * 60 * 1000) },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("unverified_stale_fix");
  });

  it("flags a fresh fix well outside the radius as unverified_too_far", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: FAR.lat, lng: FAR.lng, updatedAt: fresh(10), accuracyMeters: 10 },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("unverified_too_far");
    expect(ev.distance_m).toBeGreaterThan(1000);
  });

  it("widens the radius by a coarse fix's accuracy but still records it unverified", () => {
    // ~222 m away with 300 m accuracy: inside the widened radius, so not
    // too_far — but accuracy worse than the preferred 50 m is unverified.
    const ev = evaluateArrivalEvidence({
      fix: { lat: 32.7575, lng: -97.3308, updatedAt: fresh(10), accuracyMeters: 300 },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("unverified_poor_accuracy");
  });

  it("flags accuracy worse than 50 m even at the destination", () => {
    const ev = evaluateArrivalEvidence({
      fix: { lat: DEST.lat, lng: DEST.lng, updatedAt: fresh(10), accuracyMeters: 80 },
      destinationLat: DEST.lat, destinationLng: DEST.lng, now: NOW,
    });
    expect(ev.status).toBe("unverified_poor_accuracy");
  });
});
