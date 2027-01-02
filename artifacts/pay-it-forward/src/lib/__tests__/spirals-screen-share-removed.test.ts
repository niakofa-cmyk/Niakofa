import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.9)(iv): the room's Screen Share toggle captured
// getDisplayMedia and toasted "Others can see your screen" but never
// published the track through the LiveKit transport and never rendered
// it anywhere — nobody else could see the screen. A control that
// misleads is worse than none, so the button, toggle, indicator, and
// capture state are removed until real publishing lands as its own
// slice. The other Creator Tools (Poll, Q&A, Auto-Remove) stay wired.
const room = readFileSync(
  new URL("../../pages/audio-circle-room.tsx", import.meta.url),
  "utf8",
);

describe("spirals screen-share control removed (§11 item 2.9iv)", () => {
  it("the room page carries no screen-share control, toggle, or toast", () => {
    expect(room).not.toContain("onToggleScreenShare");
    expect(room).not.toContain("toggleScreenShare");
    expect(room).not.toContain('label="Screen Share"');
    expect(room).not.toContain("getDisplayMedia");
    expect(room).not.toContain("Others can see your screen");
    expect(room).not.toContain("Screen sharing started");
  });

  it("the screen-share capture state and indicator are gone", () => {
    expect(room).not.toContain("screenSharing");
    expect(room).not.toContain("screenStream");
  });

  it("the other Creator Tools stay wired in the Manage panel", () => {
    expect(room).toContain('label="Poll"');
    expect(room).toContain("onOpenQA");
    expect(room).toContain("onToggleAutoRemove");
  });
});
