import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §2 / build order §11 item 2.6 slice 6 (adopted
// 2026-12-31): the Trip HUD on the active-request page no longer carries
// an earnings pill or a tip button. Helping is never paid and tips are
// out — gratitude routes into the community cost fund in the helper's
// honor, never to the helper — so the in-trip surface must not project
// an amount the helper will "earn" or offer a direct tip to the helper.
// This pin covers the request-active (Trip HUD) surface only: the
// completion call, settlement, and the request-detail TipModal surface
// are unchanged; server-side tip retirement is §11 item 6.
const requestActive = readFileSync(
  new URL("../../pages/request-active.tsx", import.meta.url),
  "utf8",
);

describe("trip HUD — no earnings pill, no tip button (§11 item 2.6)", () => {
  it("does not project an earn amount in the HUD", () => {
    expect(requestActive).not.toContain("earnAmount");
    expect(requestActive).not.toContain("+$");
  });

  it("does not offer a tip to the helper from the trip surface", () => {
    expect(requestActive).not.toContain("Send a Tip");
    expect(requestActive).not.toContain("TipModal");
    expect(requestActive).not.toContain("showTip");
  });

  it("still thanks the helper and completes through the same endpoint", () => {
    expect(requestActive).toContain("Thank you for helping a neighbor!");
    expect(requestActive).toContain("/complete`,");
  });
});
