import { afterEach, describe, expect, it } from "@jest/globals";
import { fuzzHelperCoords, helperNearbyCandidateBounds } from "../lib/helper-tracking";
import { stableLocationFuzzOffsets } from "../lib/location-fuzz";
import { fuzzRequestCoordinates } from "../lib/request-location";

const sourcePoint = { lat: 37.12345, lng: -96.65432 };
const testSecret = "synthetic-location-fuzz-key-for-unit-tests-2026";
const previousSessionSecret = process.env.SESSION_SECRET;

function distanceMeters(
  first: { lat: number; lng: number },
  second: { lat: number; lng: number },
): number {
  const radians = Math.PI / 180;
  const dLat = (second.lat - first.lat) * radians;
  const dLng = (second.lng - first.lng) * radians;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(first.lat * radians) * Math.cos(second.lat * radians) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function publicRequestOffsets(requestId: number, lat: number) {
  const h1 = (requestId * 2654435761) >>> 0;
  const h2 = (requestId * 1234567891 + 9876543) >>> 0;
  return {
    lat: ((h1 % 10000) / 10000 - 0.5) * 0.002,
    lng: ((h2 % 10000) / 10000 - 0.5) * 0.002 / Math.cos(lat * Math.PI / 180),
  };
}

function publicHelperOffsets(userId: number, lat: number) {
  const h1 = Math.abs(Math.sin(userId * 127.1 + 43758.5453) * 43758.5453);
  const h2 = Math.abs(Math.sin(userId * 311.7 + 78231.1234) * 78231.1234);
  return {
    lat: ((h1 % 10000) / 10000 - 0.5) * 0.002,
    lng: ((h2 % 10000) / 10000 - 0.5) * 0.002 / Math.cos(lat * Math.PI / 180),
  };
}

afterEach(() => {
  if (previousSessionSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = previousSessionSecret;
});

describe("nearby location probing privacy", () => {
  it("uses private, purpose-separated jitter that public IDs cannot reverse", () => {
    process.env.SESSION_SECRET = testSecret;

    const requestId = 184;
    const requestPin = fuzzRequestCoordinates(
      sourcePoint.lat,
      sourcePoint.lng,
      requestId,
      "low",
    );
    const oldRequestOffset = publicRequestOffsets(requestId, sourcePoint.lat);
    const requestRecovered = {
      lat: requestPin.lat - oldRequestOffset.lat,
      lng: requestPin.lng - oldRequestOffset.lng,
    };
    expect(distanceMeters(requestRecovered, sourcePoint)).toBeGreaterThan(10);
    expect(requestPin).toEqual(fuzzRequestCoordinates(
      sourcePoint.lat,
      sourcePoint.lng,
      requestId,
      "low",
    ));

    const helperId = 184;
    const helperPin = fuzzHelperCoords(sourcePoint.lat, sourcePoint.lng, helperId);
    const oldHelperOffset = publicHelperOffsets(helperId, sourcePoint.lat);
    const helperRecovered = {
      lat: helperPin.lat - oldHelperOffset.lat,
      lng: helperPin.lng - oldHelperOffset.lng,
    };
    expect(distanceMeters(helperRecovered, sourcePoint)).toBeGreaterThan(10);
    expect(helperPin).toEqual(fuzzHelperCoords(sourcePoint.lat, sourcePoint.lng, helperId));
    expect(stableLocationFuzzOffsets("request", requestId))
      .not.toEqual(stableLocationFuzzOffsets("helper", helperId));
  });

  it("keeps server-side helper candidates wide enough for the complete fuzz envelope", () => {
    process.env.SESSION_SECRET = testSecret;
    const helperId = 184;
    const helperPin = fuzzHelperCoords(sourcePoint.lat, sourcePoint.lng, helperId);
    const bounds = helperNearbyCandidateBounds(helperPin, 0.001);

    expect(sourcePoint.lat).toBeGreaterThanOrEqual(bounds.latitudeMin);
    expect(sourcePoint.lat).toBeLessThanOrEqual(bounds.latitudeMax);
    if (bounds.longitudeMin !== undefined && bounds.longitudeMax !== undefined) {
      expect(sourcePoint.lng).toBeGreaterThanOrEqual(bounds.longitudeMin);
      expect(sourcePoint.lng).toBeLessThanOrEqual(bounds.longitudeMax);
    }
    expect(bounds.latitudeMax - bounds.latitudeMin).toBeGreaterThan(0.002);
  });

  it("omits unsafe longitude prefilters at poles and across the dateline", () => {
    const nearPole = helperNearbyCandidateBounds({ lat: 89.999, lng: 10 }, 1);
    const acrossDateline = helperNearbyCandidateBounds({ lat: 10, lng: 179.999 }, 1);

    expect(nearPole.longitudeMin).toBeUndefined();
    expect(nearPole.longitudeMax).toBeUndefined();
    expect(acrossDateline.longitudeMin).toBeUndefined();
    expect(acrossDateline.longitudeMax).toBeUndefined();
  });
});
