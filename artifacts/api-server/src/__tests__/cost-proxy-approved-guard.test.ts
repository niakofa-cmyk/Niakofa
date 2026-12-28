import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const navigationPath = new URL("../routes/navigation.ts", import.meta.url);
const webrtcIcePath = new URL("../routes/webrtc-ice.ts", import.meta.url);

// Both routes spend money/quota on behalf of the caller: navigation proxies
// the paid Mapbox Directions API, and webrtc-ice mints short-lived TURN
// credentials. They mounted requireAuth only, so a pending/denied account
// could burn Mapbox quota and mint TURN credentials even though the
// features they serve (active-request navigation, calls/circles) already
// require an approved account.
describe("cost-bearing proxy approved-account guard", () => {
  it("requires an approved account for Mapbox navigation routing", async () => {
    const src = await fs.readFile(navigationPath, "utf8");
    expect(src).toMatch(
      /router\.get\("\/navigation\/route", requireAuth, requireApproved, navigationLimiter,/,
    );
  });

  it("requires an approved account to mint TURN credentials", async () => {
    const src = await fs.readFile(webrtcIcePath, "utf8");
    expect(src).toMatch(
      /router\.get\("\/webrtc-ice-servers", requireAuth, requireApproved, generalApiLimiter,/,
    );
  });
});
