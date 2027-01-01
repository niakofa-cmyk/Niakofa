import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 build order (2.5) safety & steward
// operations (adopted 2026-12-31): SOS policy — 911 first and largest;
// the Niakofa SOS alert is described as supplemental only (it notifies
// emergency contacts and moderators; it is NOT an emergency service and
// does not contact emergency services). This also closes daily-test
// item 12(e): /safety promised an in-app SOS button, but community map
// mode swapped the TopBar's left slot to the Civic Portal icon, so no
// SOS control was visible on the map in the default mode. The SOS
// button must be present in every map mode.
const topBar = readFileSync(
  new URL("../../components/TopBar.tsx", import.meta.url),
  "utf8",
);
const publicPages = readFileSync(
  new URL("../../pages/public-pages.tsx", import.meta.url),
  "utf8",
);

describe("SOS policy (§11 item 2.5 / daily-test 12e)", () => {
  it("keeps the SOS button in the left slot in every map mode", () => {
    expect(topBar).toContain('aria-label="SOS — emergency safety options"');
    // The community-mode swap of the SOS slot must not return.
    expect(topBar).not.toContain("swaps the left SOS button");
    expect(topBar).toContain("The left slot is ALWAYS the SOS button");
    // Civic Portal still exists in community mode — in the right group.
    expect(topBar).toContain("onCivicPortalClick && (");
    expect(topBar).toContain('aria-label="Civic portal — browse county needs"');
  });

  it("puts Call 911 first and largest in the SOS modal", () => {
    const call911 = topBar.indexOf("Call 911 — Emergency Services");
    const sosAlert = topBar.indexOf("SOS — Alert Contacts & Moderators");
    expect(call911).toBeGreaterThan(-1);
    expect(sosAlert).toBeGreaterThan(-1);
    expect(call911).toBeLessThan(sosAlert);
    expect(topBar).toContain('href="tel:911"');
  });

  it("describes the Niakofa alert as supplemental, never a 911 substitute", () => {
    expect(topBar).toContain("call 911 first");
    expect(topBar).toContain("SOS alert is supplemental only");
    expect(topBar).toContain("does not contact emergency services");
    expect(topBar).toContain("Supplemental only — the SOS alert does not call 911.");
  });

  it("reconciles the public /safety page with the visible control", () => {
    expect(publicPages).toContain(
      "The SOS button at the top of the map — visible in every map mode",
    );
    expect(publicPages).toContain("alerts Niakofa moderators and your emergency contacts");
    expect(publicPages).toContain("It is supplemental only");
    expect(publicPages).toContain("does not contact emergency services for you");
    // The stale claim about who SOS alerts must not return.
    expect(publicPages).not.toContain("alerts your matched helper and emergency contacts");
  });
});
