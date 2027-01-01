import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §2 / build order §11.1 slice 3 (adopted
// 2026-12-31): completion is reframed as confirmation + thanks. On the
// active-request page, completing a request must not promise or announce
// wallet money — no "added to your wallet" earnings language at the
// completion moment. The completion call itself and any server-side cost
// settlement are unchanged; this pin covers helper-facing copy only.
// (The trip HUD amount pill and the tip button retired in §11 item 2.6
// slice 6 — see trip-hud-mutual-aid.test.ts.)
const requestActive = readFileSync(
  new URL("../../pages/request-active.tsx", import.meta.url),
  "utf8",
);

describe("completion — confirmation + thanks (§11.1 slice 3)", () => {
  it("does not promise wallet money on completion", () => {
    expect(requestActive).not.toContain("will be added to your wallet on completion");
    expect(requestActive).not.toContain("added to your wallet");
  });

  it("thanks the helper at completion", () => {
    expect(requestActive).toContain("Thank you for helping a neighbor!");
    expect(requestActive).toContain(
      "Completing this confirms the help happened — thank you for showing up for a neighbor.",
    );
  });

  it("still completes through the same completion endpoint", () => {
    expect(requestActive).toContain("/complete`,");
    expect(requestActive).toContain("Request Completed!");
  });
});
