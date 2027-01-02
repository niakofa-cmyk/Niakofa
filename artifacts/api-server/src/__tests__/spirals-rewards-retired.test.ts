import { readFileSync } from "node:fs";

const audioCirclesRoute = readFileSync(new URL("../routes/audio-circles.ts", import.meta.url), "utf8");
const launchGate = readFileSync(new URL("../middlewares/launch-gate.ts", import.meta.url), "utf8");

// §11 item (2.9)(vi) — Spirals rewards machinery retirement (owner
// decision 2027-01-01): rewards are out under the free mutual-aid model.
// The community-stats endpoint's achievements/reputation builder is
// deleted; the endpoint keeps only its factual activity counts, and it
// is no longer a REWARDS-gated surface in the launch gate.
describe("spirals rewards machinery retired (§11 item 2.9vi)", () => {
  it("the endpoint computes no trust score and no reputation level", () => {
    expect(audioCirclesRoute).not.toContain("trustScore");
    expect(audioCirclesRoute).not.toContain("reputation_level");
    expect(audioCirclesRoute).not.toContain("reputationLevel");
    expect(audioCirclesRoute).not.toContain("Circle Veteran");
    expect(audioCirclesRoute).not.toContain("Community Leader");
  });

  it("the achievements and milestones builders are gone", () => {
    expect(audioCirclesRoute).not.toContain("First Circle");
    expect(audioCirclesRoute).not.toContain("Serial Host");
    expect(audioCirclesRoute).not.toContain("Circle Master");
    expect(audioCirclesRoute).not.toContain("Chatterbox");
    expect(audioCirclesRoute).not.toContain("achievements:");
    expect(audioCirclesRoute).not.toContain("milestones:");
  });

  it("the endpoint keeps its factual activity counts", () => {
    expect(audioCirclesRoute).toContain('"/audio-circles/community-stats"');
    expect(audioCirclesRoute).toContain("total_circles_hosted");
    expect(audioCirclesRoute).toContain("total_speaking_time_minutes");
    expect(audioCirclesRoute).toContain("total_reactions_given");
  });

  it("the launch gate no longer treats community-stats as a rewards surface", () => {
    expect(launchGate).not.toContain("audio-circles\\/community-stats");
    expect(launchGate).toContain("leaderboard");
  });
});
