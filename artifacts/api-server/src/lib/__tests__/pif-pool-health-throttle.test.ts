import {
  evaluatePifFrontThrottle,
  pifFrontCapForBand,
  pifRequiredReserveDollars,
  poolHealthBandForPct,
  poolHealthPct,
} from "../pif-pool-health-throttle";

describe("pifRequiredReserveDollars", () => {
  it("multiplies policy terms and rounds to cents", () => {
    expect(
      pifRequiredReserveDollars({ helpersCovered: 10, guaranteedHours: 4, safetyMultiplier: 1.25, hourlyRate: 15 }),
    ).toBe(750);
    expect(
      pifRequiredReserveDollars({ helpersCovered: 3, guaranteedHours: 2.5, safetyMultiplier: 1.1, hourlyRate: 13.33 }),
    ).toBe(109.97);
  });

  it("returns 0 for non-positive or non-finite inputs", () => {
    expect(
      pifRequiredReserveDollars({ helpersCovered: 0, guaranteedHours: 4, safetyMultiplier: 1.25, hourlyRate: 15 }),
    ).toBe(0);
    expect(
      pifRequiredReserveDollars({ helpersCovered: 10, guaranteedHours: 4, safetyMultiplier: 1.25, hourlyRate: Number.NaN }),
    ).toBe(0);
  });
});

describe("poolHealthPct / poolHealthBandForPct", () => {
  it("mirrors the pool stats thresholds (100 healthy, 40 low)", () => {
    expect(poolHealthPct(750, 750)).toBe(100);
    expect(poolHealthPct(1500, 750)).toBe(100); // capped at 100
    expect(poolHealthPct(375, 750)).toBe(50);
    expect(poolHealthPct(0, 750)).toBe(0);
    expect(poolHealthPct(2.05, 750)).toBe(0);
    expect(poolHealthBandForPct(100)).toBe("healthy");
    expect(poolHealthBandForPct(99)).toBe("low");
    expect(poolHealthBandForPct(40)).toBe("low");
    expect(poolHealthBandForPct(39)).toBe("critical");
  });

  it("treats a zero required reserve as fully healthy", () => {
    expect(poolHealthPct(0, 0)).toBe(100);
    expect(poolHealthBandForPct(poolHealthPct(0, 0))).toBe("healthy");
  });
});

describe("pifFrontCapForBand", () => {
  it("healthy keeps the $30 cap, low halves it, critical allows no self-serve front", () => {
    expect(pifFrontCapForBand("healthy")).toBe(30);
    expect(pifFrontCapForBand("low")).toBe(15);
    expect(pifFrontCapForBand("critical")).toBe(0);
  });
});

describe("evaluatePifFrontThrottle", () => {
  it("allows up to $30 when the pool is healthy", () => {
    const t = evaluatePifFrontThrottle({ front: 30, balance: 900, requiredReserve: 750 });
    expect(t).toMatchObject({ band: "healthy", pool_health_pct: 100, cap: 30, allowed: true });
    expect(evaluatePifFrontThrottle({ front: 30.01, balance: 900, requiredReserve: 750 }).allowed).toBe(false);
  });

  it("allows up to $15 when the pool is low", () => {
    const t = evaluatePifFrontThrottle({ front: 15, balance: 375, requiredReserve: 750 });
    expect(t).toMatchObject({ band: "low", pool_health_pct: 50, cap: 15, allowed: true });
    expect(evaluatePifFrontThrottle({ front: 20, balance: 375, requiredReserve: 750 }).allowed).toBe(false);
  });

  it("blocks any positive front when the pool is critical, but never a $0 front", () => {
    const t = evaluatePifFrontThrottle({ front: 5, balance: 2.05, requiredReserve: 750 });
    expect(t).toMatchObject({ band: "critical", cap: 0, allowed: false });
    expect(evaluatePifFrontThrottle({ front: 0, balance: 2.05, requiredReserve: 750 }).allowed).toBe(true);
  });
});
