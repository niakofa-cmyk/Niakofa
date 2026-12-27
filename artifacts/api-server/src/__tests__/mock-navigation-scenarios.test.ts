/**
 * Mock navigation / distance scenarios (local simulation only).
 *
 * Simulates a helper moving toward a requester in Fort Worth across
 * distances and help categories, exercising the real geo + matching
 * code. No DB, network, payments, or messages.
 */
import { distanceMiles, distanceMeters, estimateEtaMinutes } from "../lib/geo";
import { computeMatchScore } from "../lib/matching";

const DEST = { lat: 32.7254, lng: -97.3208 }; // Fort Worth
const ARRIVED_M = 15; // navigation.ts / NavigationOverlay threshold

/** Point `miles` due north of DEST (1 deg lat ≈ 69 mi). */
function northOf(miles: number) {
  return { lat: DEST.lat + miles / 69, lng: DEST.lng };
}

/** Interpolate helper position toward DEST in `steps` GPS ticks. */
function simulateApproach(startMiles: number, steps = 20) {
  const start = northOf(startMiles);
  const ticks: { distMi: number; distM: number; eta: number | null }[] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const lat = start.lat + (DEST.lat - start.lat) * f;
    const lng = start.lng + (DEST.lng - start.lng) * f;
    const distMi = distanceMiles(lat, lng, DEST.lat, DEST.lng);
    ticks.push({ distMi, distM: distanceMeters(lat, lng, DEST.lat, DEST.lng), eta: estimateEtaMinutes(distMi) });
  }
  return ticks;
}

describe("mock movement toward requester", () => {
  it.each([0, 0.1, 0.5, 1, 3, 5, 10, 15, 30])(
    "distance + ETA decrease monotonically and end arrived (%s mi start)",
    (startMiles) => {
      const ticks = simulateApproach(startMiles);
      for (let i = 1; i < ticks.length; i++) {
        expect(ticks[i].distMi).toBeLessThanOrEqual(ticks[i - 1].distMi + 1e-9);
        expect(ticks[i].eta!).toBeLessThanOrEqual(ticks[i - 1].eta!);
      }
      const last = ticks[ticks.length - 1];
      expect(last.distM).toBeLessThanOrEqual(ARRIVED_M);
      expect(last.eta).toBe(0);
      // Never "~0 min away" while still moving
      for (const t of ticks) if (t.distMi > 0.01) expect(t.eta!).toBeGreaterThanOrEqual(1);
    },
  );

  it("GPS jitter around destination stays within arrived threshold", () => {
    for (const [dLat, dLng] of [[0.00009, 0], [-0.00009, 0], [0, 0.0001], [0.00006, 0.00006]]) {
      expect(distanceMeters(DEST.lat + dLat, DEST.lng + dLng, DEST.lat, DEST.lng)).toBeLessThanOrEqual(ARRIVED_M);
    }
    // ~55m away is NOT arrived
    expect(distanceMeters(DEST.lat + 0.0005, DEST.lng, DEST.lat, DEST.lng)).toBeGreaterThan(ARRIVED_M);
  });

  it("antipodal / extreme coords stay finite (no NaN)", () => {
    for (const [a, b, c, d] of [[0, 0, 0, 180], [32.7, -97.3, -32.7, 82.7], [89, 0, -89, 180], [0, -180, 0, 180]]) {
      expect(Number.isFinite(distanceMiles(a, b, c, d))).toBe(true);
      expect(Number.isFinite(distanceMeters(a, b, c, d))).toBe(true);
    }
  });
});

describe("estimateEtaMinutes", () => {
  it("floors positive distances at 1 minute, 3 min/mile after", () => {
    expect(estimateEtaMinutes(0)).toBe(0);
    expect(estimateEtaMinutes(0.05)).toBe(1);
    expect(estimateEtaMinutes(0.16)).toBe(1);
    expect(estimateEtaMinutes(1)).toBe(3);
    expect(estimateEtaMinutes(5)).toBe(15);
    expect(estimateEtaMinutes(15)).toBe(45);
  });
  it("invalid distance hides ETA", () => {
    expect(estimateEtaMinutes(null)).toBeNull();
    expect(estimateEtaMinutes(undefined)).toBeNull();
    expect(estimateEtaMinutes(NaN)).toBeNull();
    expect(estimateEtaMinutes(-1)).toBeNull();
    expect(estimateEtaMinutes(Infinity)).toBeNull();
  });
});

describe("claim-distance scenarios (max travel 15 mi default)", () => {
  it.each([
    ["groceries", "medium", 0.5, true],
    ["yard_work", "low", 4.9, true],
    ["transportation", "high", 14.9, true],
    ["moving_labor", "medium", 15.1, false],
    ["errands", "low", 30, false],
  ])("%s %s at %s mi within-radius=%s", (_cat, _urg, miles, within) => {
    const h = northOf(miles as number);
    const dist = distanceMiles(h.lat, h.lng, DEST.lat, DEST.lng);
    expect(dist).toBeCloseTo(miles as number, 0);
    expect(dist <= 15).toBe(within);
  });
});

describe("matching across categories/distances", () => {
  const helper = { helper_skills: ["yard_work", "plumbing", "elder_care", "cooking"], specialties: [] };
  it.each(["yard_work", "home_repair", "senior_care", "meal_prep"])(
    "skill-matched category %s beats unmatched at same distance",
    (cat) => {
      const matched = computeMatchScore(helper, cat, "medium", 2).score;
      const unmatched = computeMatchScore(helper, "tutoring", "medium", 2).score;
      expect(matched).toBeGreaterThan(unmatched);
    },
  );
  it("nearer helper outranks farther; emergency outranks low", () => {
    const near = computeMatchScore(helper, "groceries", "medium", 0.5).score;
    const far = computeMatchScore(helper, "groceries", "medium", 9).score;
    expect(near).toBeGreaterThan(far);
    const emerg = computeMatchScore(helper, "groceries", "emergency", 9).score;
    const low = computeMatchScore(helper, "groceries", "low", 0.5).score;
    expect(emerg).toBeGreaterThan(low);
  });
  it("rematch: second helper at same price/distance scores independently of dropped helper", () => {
    const dropped = computeMatchScore(helper, "yard_work", "high", 3).score;
    const replacement = computeMatchScore(
      { helper_skills: ["yard_work"], specialties: [] }, "yard_work", "high", 3,
    ).score;
    expect(replacement).toBe(dropped);
  });
});

describe("en-route ETA / off-route / reroute / arrival scenarios", () => {
  const OFF_ROUTE_M = 80; // NavigationOverlay + request-active threshold

  it("en-route ticks: ETA counts down as helper closes distance", () => {
    const ticks = simulateApproach(6, 12); // 6 mi, ~18 min at 3 min/mi
    expect(ticks[0].eta).toBe(18);
    const etas = ticks.map((t) => t.eta!);
    expect(etas).toEqual([...etas].sort((a, b) => b - a));
    expect(etas[etas.length - 1]).toBe(0);
  });

  it("off-route deviation >80m is detectable; on-route jitter is not", () => {
    // Route runs due north into DEST; helper deviates east by ~100m / ~30m.
    const onRoute = { lat: DEST.lat + 0.01, lng: DEST.lng };
    const jitter = { lat: onRoute.lat, lng: DEST.lng + 0.0003 }; // ~28m east
    const deviated = { lat: onRoute.lat, lng: DEST.lng + 0.0011 }; // ~103m east
    const crossTrack = (p: { lat: number; lng: number }) =>
      distanceMeters(p.lat, p.lng, p.lat, DEST.lng);
    expect(crossTrack(jitter)).toBeLessThan(OFF_ROUTE_M);
    expect(crossTrack(deviated)).toBeGreaterThan(OFF_ROUTE_M);
  });

  it("reroute from deviated position recomputes a longer remaining distance/ETA", () => {
    const onRoute = northOf(2);
    const deviated = { lat: onRoute.lat, lng: DEST.lng + 0.02 }; // ~1.2 mi east
    const etaOn = estimateEtaMinutes(distanceMiles(onRoute.lat, onRoute.lng, DEST.lat, DEST.lng))!;
    const etaOff = estimateEtaMinutes(distanceMiles(deviated.lat, deviated.lng, DEST.lat, DEST.lng))!;
    expect(etaOff).toBeGreaterThan(etaOn);
    // After reroute + approach from deviated point, arrival still reached.
    const ticks: number[] = [];
    for (let i = 0; i <= 10; i++) {
      const f = i / 10;
      ticks.push(distanceMeters(
        deviated.lat + (DEST.lat - deviated.lat) * f,
        deviated.lng + (DEST.lng - deviated.lng) * f,
        DEST.lat, DEST.lng,
      ));
    }
    expect(ticks[ticks.length - 1]).toBeLessThanOrEqual(ARRIVED_M);
  });

  it("arrival fires once inside 15m, not at 50m approaching band", () => {
    const approaching = distanceMeters(DEST.lat + 0.00045, DEST.lng, DEST.lat, DEST.lng); // ~50m
    const arrived = distanceMeters(DEST.lat + 0.0001, DEST.lng, DEST.lat, DEST.lng); // ~11m
    expect(approaching).toBeGreaterThan(ARRIVED_M);
    expect(approaching).toBeLessThanOrEqual(60);
    expect(arrived).toBeLessThanOrEqual(ARRIVED_M);
  });

  it("helper drop + rematch: replacement en-route ETA from farther out still converges", () => {
    const first = simulateApproach(1, 4); // dropped at ~0.5 mi
    expect(first[2].distMi).toBeCloseTo(0.5, 1);
    const replacement = simulateApproach(4, 16);
    expect(replacement[0].eta).toBe(12);
    expect(replacement[replacement.length - 1].distM).toBeLessThanOrEqual(ARRIVED_M);
  });
});
