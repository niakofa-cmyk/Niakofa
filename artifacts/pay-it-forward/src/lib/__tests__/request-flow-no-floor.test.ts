import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §2 / build order §11.1 slice 2 (adopted
// 2026-12-31): a request carries what, where, when, and anything the
// helper should know. There is no floor: the request-creation form must
// not collect a duration estimate whose stated purpose was feeding the
// Community Pool's helper-minimum / compensation-floor calculation, and
// must not send estimated_hours when posting. (The server column and
// the civic-portal flow keep legacy estimated_hours handling; this pin
// covers the member request form only. Amount fields for the still-live
// Pay Now / PIF types retire in later §11 slices.)
const requestNew = readFileSync(
  new URL("../../pages/request-new.tsx", import.meta.url),
  "utf8",
);

describe("request flow — no floor input (§11.1 slice 2)", () => {
  it("does not render the Estimated Hours floor input", () => {
    expect(requestNew).not.toContain('name="estimated_hours"');
    expect(requestNew).not.toContain("Estimated Hours");
    expect(requestNew).not.toContain("helps ensure fair pay");
    expect(requestNew).not.toContain("calculating a helper minimum");
  });

  it("does not validate or submit estimated_hours", () => {
    expect(requestNew).not.toContain("values.estimated_hours");
    expect(requestNew).not.toContain("At least 0.5 hours");
    expect(requestNew).not.toContain("Max 24 hours");
  });

  it("still posts the request itself (title, category, location)", () => {
    expect(requestNew).toContain("title: values.title,");
    expect(requestNew).toContain("lat: pinLocation.lat,");
    expect(requestNew).toContain("lng: pinLocation.lng,");
  });
});
