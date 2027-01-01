import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 item 2.6 remainder / §14 (adopted
// 2026-12-31): the helper dashboard no longer carries paid-model
// surfaces. The "Earned" stat card showed the benevolence balance as
// dollars earned — benevolence is an honor record, never money owed to
// the helper — and the Community Floor Rate card advertised the wage
// floor used to price a helper's time, which the free model retires.
// The dashboard keeps its honor stats (neighbors helped, trust) and
// the "help is given freely" card. This pin covers the helper
// dashboard only: the Benevolence Impact feed resolves with the
// wallet-retirement item, and the server-side wage computation is
// unchanged.
const dashboard = readFileSync(
  new URL("../../pages/helper-dashboard.tsx", import.meta.url),
  "utf8",
);

describe("helper dashboard — no earned-money or floor-rate cards (§11 item 2.6)", () => {
  it("does not show the benevolence balance as money earned", () => {
    expect(dashboard).not.toContain("benevolence_wallet");
    expect(dashboard).not.toContain(">Earned<");
  });

  it("does not advertise a community floor rate", () => {
    expect(dashboard).not.toContain("Community Floor Rate");
    expect(dashboard).not.toContain("floor rate");
    expect(dashboard).not.toContain("minimum_hourly_rate");
    expect(dashboard).not.toContain("wageInfo");
  });

  it("keeps the honor stats and the free-help framing", () => {
    expect(dashboard).toContain(">Completed<");
    expect(dashboard).toContain("Help Is Given Freely");
    expect(dashboard).toContain("Helping is voluntary and unpaid");
  });
});
