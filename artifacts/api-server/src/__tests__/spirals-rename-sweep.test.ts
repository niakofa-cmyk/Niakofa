import { readFileSync } from "node:fs";

const audioCirclesRoute = readFileSync(new URL("../routes/audio-circles.ts", import.meta.url), "utf8");
const circleRecordingsRoute = readFileSync(new URL("../routes/circle-recordings.ts", import.meta.url), "utf8");
const rateLimit = readFileSync(new URL("../middlewares/rate-limit.hardened.ts", import.meta.url), "utf8");

// §11 item (2.9)(i) — Spirals rename sweep: the product name is "Spirals";
// the internal layer (DB tables, /api/audio-circles paths, circle_* WS
// events, file names) keeps "circle" permanently by design, but every
// user-facing server error string must say "Spiral" — these strings
// surface verbatim as toasts in the client. The rewards-era achievement
// copy in the community-stats builder is NOT renamed here: that
// machinery is retired outright in item (2.9)(vi).
describe("spirals rename sweep contract (§11 item 2.9i)", () => {
  it("no error response in the Spiral route files carries the old name", () => {
    const errorStrings = (src: string) =>
      [...src.matchAll(/error:\s*"([^"]*)"/g)].map((m) => m[1]);
    for (const message of [...errorStrings(audioCirclesRoute), ...errorStrings(circleRecordingsRoute)]) {
      expect(message).not.toMatch(/\bCircles?\b/);
    }
  });

  it("the missing-room errors say Spiral not found", () => {
    expect(audioCirclesRoute).not.toContain("Circle not found");
    // 3 at the (2.9)(i) sweep; +2 in (2.10)(i) — the scheduling routes'
    // per-space list and schedule-create circle 404s use the same string;
    // +1 in (2.10)(v) — the scheduled-session start route's space 404.
    expect(audioCirclesRoute.split("Spiral not found").length - 1).toBe(6);
  });

  it("the kick-self message points at the End Spiral button that actually exists", () => {
    expect(audioCirclesRoute).toContain("use End Spiral instead");
    expect(audioCirclesRoute).not.toContain("End Circle");
  });

  it("recording access errors use the Spiral name", () => {
    expect(audioCirclesRoute).toContain("Only Spiral participants can view recordings");
    expect(circleRecordingsRoute).toContain("Join the Spiral before viewing recording state");
    expect(circleRecordingsRoute.split("Only Spiral participants can play this recording").length - 1).toBe(2);
    expect(circleRecordingsRoute).not.toContain("Circle participants");
  });

  it("the dormant circle-control rate limiter message is swept too", () => {
    expect(rateLimit).toContain("You're interacting with Spirals a little fast.");
    expect(rateLimit).not.toContain("interacting with Circles");
  });
});
