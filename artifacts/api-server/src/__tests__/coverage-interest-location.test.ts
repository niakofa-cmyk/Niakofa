import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { roundCoordinate } from "../lib/civic-need-location";

const source = readFileSync(
  new URL("../routes/coverage-interest.ts", import.meta.url),
  "utf8",
);

describe("coverage interest location privacy", () => {
  it("coarsens the exact request pin to ~1km", () => {
    expect(roundCoordinate(32.755512)).toBe(32.76);
    expect(roundCoordinate(-97.330765)).toBe(-97.33);
  });

  it("never stores or returns raw coordinates", () => {
    expect(source).toContain("lat: roundCoordinate(parsed.data.lat)");
    expect(source).toContain("lng: roundCoordinate(parsed.data.lng)");
    expect(source).toContain("lat: roundCoordinate(row.lat)");
    expect(source).toContain("lng: roundCoordinate(row.lng)");
    expect(source).not.toMatch(/lat: parsed\.data\.lat/);
    expect(source).not.toMatch(/interests: rows/);
  });
});
