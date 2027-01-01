import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item 2.7 remainder (owner-directed 2027-01-01): mode-switch fixes.
// (a) The map TopBar helper switch renders in BOTH states for approved
//     helpers — it used to render only while already ON, so helper mode
//     could not be turned ON from the map — with a visible state label:
//     "Online" while helping, "Resting" while off (a labeled REST state).
// (b) Settings carries the same single mode toggle for approved helpers.
// (c) Going OFFLINE with an active claimed job asks for confirmation in
//     the ONE setter every switch calls (AppContext), naming the job and
//     where to return to it — no surface can bypass the guard.
// (d) The map's floating bird nav button carries a visible "Menu" label.
const topBar = readFileSync(
  new URL("../../components/TopBar.tsx", import.meta.url),
  "utf8",
);
const appContext = readFileSync(
  new URL("../AppContext.tsx", import.meta.url),
  "utf8",
);
const settings = readFileSync(
  new URL("../../pages/settings.tsx", import.meta.url),
  "utf8",
);
const bottomNav = readFileSync(
  new URL("../../components/BottomNav.tsx", import.meta.url),
  "utf8",
);

describe("mode switch (§11 item 2.7 remainder)", () => {
  it("renders the TopBar switch for approved helpers in both states, labeled Online / Resting", () => {
    expect(topBar).toContain('currentUser?.helper_status === "approved"');
    expect(topBar).toContain('helperModeActive ? "Online" : "Resting"');
    expect(topBar).toContain("checked={helperModeActive}");
    expect(topBar).toContain("onCheckedChange={setHelperModeActive}");
    // The old ON-only gate is gone: the switch no longer hides behind
    // helperModeActive being true.
    expect(topBar).not.toContain("{helperModeActive ? (\n            <div\n              className=\"flex items-center gap-2 pl-2.5 pr-1.5 py-1.5 rounded-full backdrop-blur-md border bg-green-500/20");
  });

  it("guards going offline with an active job in the shared AppContext setter", () => {
    expect(appContext).toContain("if (!active && helperModeActive && activeRequestId != null)");
    expect(appContext).toContain("Go offline and rest?");
    expect(appContext).toContain("Stay online");
    expect(appContext).toContain("Rest — go offline");
    // The confirmation names the job (fetched by id) and says the job
    // stays the helper's and where to return to it.
    expect(appContext).toContain("/api/requests/${activeRequestId}");
    expect(appContext).toContain("the job stays yours");
    expect(appContext).toContain("return to it from Helping or the banner on the map");
    // Confirming applies the switch through the ungated internal path.
    expect(appContext).toContain("applyHelperModeActive(false)");
  });

  it("adds the mode toggle to Settings for approved helpers, with the REST framing", () => {
    expect(settings).toContain('id: "helper-mode"');
    expect(settings).toContain('currentUser?.helper_status === "approved"');
    expect(settings).toContain("function HelperModeSettings()");
    expect(settings).toContain('tx("You\'re resting")');
    expect(settings).toContain('tx("You\'re online")');
    expect(settings).toContain("onCheckedChange={setHelperModeActive}");
  });

  it("labels the map's floating bird nav button with a visible Menu caption", () => {
    expect(bottomNav).toContain('{tx("Menu")}');
    expect(bottomNav).toContain("nk-river-map-toggle");
  });
});
