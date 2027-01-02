import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.9)(vi): the Spirals rewards machinery is RETIRED (owner
// decision 2027-01-01 — rewards are out under the free mutual-aid model
// because anything help earns reads as payment). The discovery page's
// community-stats card was never populated (its state setter was never
// called) and existed only behind the rewards flag, so the card, its
// state, and its types are deleted outright — not renamed or re-gated.
const discovery = readFileSync(
  new URL("../../pages/audio-circles.tsx", import.meta.url),
  "utf8",
);

describe("spirals rewards card retired (§11 item 2.9vi)", () => {
  it("the discovery page carries no community-stats card or state", () => {
    expect(discovery).not.toContain("communityStats");
    expect(discovery).not.toContain("CommunityStats");
    expect(discovery).not.toContain("setShowStatsModal");
  });

  it("the rewards types are gone", () => {
    expect(discovery).not.toContain("CircleAchievement");
    expect(discovery).not.toContain("CircleMilestone");
    expect(discovery).not.toContain("reputation_level");
    expect(discovery).not.toContain("Trust Score");
  });

  it("the discovery page no longer consults the rewards flag", () => {
    expect(discovery).not.toContain("isLaunchFeatureEnabled");
  });
});
