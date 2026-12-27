import {
  isValidMiles,
  SERVICE_RADIUS_MILES,
  MAX_TRAVEL_MILES,
} from "../lib/settings-validation";

describe("settings distance validation", () => {
  it("accepts in-range values including bounds", () => {
    expect(isValidMiles(1, SERVICE_RADIUS_MILES)).toBe(true);
    expect(isValidMiles(50, SERVICE_RADIUS_MILES)).toBe(true);
    expect(isValidMiles(7.5, MAX_TRAVEL_MILES)).toBe(true);
    expect(isValidMiles(100, MAX_TRAVEL_MILES)).toBe(true);
  });

  it("rejects zero, negative, and oversized values", () => {
    expect(isValidMiles(0, MAX_TRAVEL_MILES)).toBe(false);
    expect(isValidMiles(-5, MAX_TRAVEL_MILES)).toBe(false);
    expect(isValidMiles(51, SERVICE_RADIUS_MILES)).toBe(false);
    expect(isValidMiles(9999, MAX_TRAVEL_MILES)).toBe(false);
  });

  it("rejects non-numbers and non-finite values", () => {
    expect(isValidMiles("10", MAX_TRAVEL_MILES)).toBe(false);
    expect(isValidMiles(null, MAX_TRAVEL_MILES)).toBe(false);
    expect(isValidMiles(Number.NaN, MAX_TRAVEL_MILES)).toBe(false);
    expect(isValidMiles(Number.POSITIVE_INFINITY, MAX_TRAVEL_MILES)).toBe(false);
  });
});
