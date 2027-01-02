import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.9)(v): the host Manage panel's Notes button only toasted
// "Shared notes coming soon" (the mobile drawer) or switched to the chat
// tab (the desktop sidebar) — no endpoint persists shared notes, so the
// button is hidden until one lands. The receive plumbing (sharedNotes
// state + the circle_notes_updated WS handler) stays live so a future
// persist endpoint can re-add the button without rebuilding it.
const room = readFileSync(
  new URL("../../pages/audio-circle-room.tsx", import.meta.url),
  "utf8",
);

describe("spirals shared-notes button hidden (§11 item 2.9v)", () => {
  it("the room page carries no Notes control or coming-soon toast", () => {
    expect(room).not.toContain("onOpenNotes");
    expect(room).not.toContain("Shared notes coming soon");
    expect(room).not.toContain('label="Notes"');
  });

  it("the other Creator Tools stay wired in the Manage panel", () => {
    expect(room).toContain('label="Poll"');
    expect(room).toContain('label="Screen Share"');
    expect(room).toContain("onToggleAutoRemove");
  });

  it("the shared-notes receive plumbing stays live", () => {
    expect(room).toContain("circle_notes_updated");
    expect(room).toContain("setSharedNotes(p.notes)");
  });
});
