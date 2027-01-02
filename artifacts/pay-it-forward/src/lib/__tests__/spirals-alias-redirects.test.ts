import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.9)(iii): the legacy Circle URLs (/audio-circles and
// /audio-circle/:id) used to render the Spirals pages in place under
// the old address. They now redirect to the canonical Spiral URLs
// (/audio-spirals and /audio-spiral/:id), matching the
// /community/circles redirect, so old bookmarks land on — and update
// to — the canonical path. The aliases stay registered through launch
// and sunset only after a post-launch traffic check shows no hits.
const app = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");
const aliasPage = readFileSync(
  new URL("../../pages/spiral-alias.tsx", import.meta.url),
  "utf8",
);

describe("spirals alias redirects (§11 item 2.9iii)", () => {
  it("the discovery alias route renders the redirect component, not the page", () => {
    expect(app).toContain(
      "component={SpiralsDiscoveryAlias}",
    );
    expect(app).not.toContain(
      "path={CIRCLE_ROUTE_ALIASES.discovery} component={AudioCirclesScreen}",
    );
  });

  it("the room alias route renders the redirect component, not the room page", () => {
    expect(app).toContain("component={SpiralRoomAlias}");
    expect(app).not.toContain(
      "path={CIRCLE_ROUTE_ALIASES.room} component={AudioCircleRoomScreen}",
    );
  });

  it("the canonical routes still render the Spirals pages", () => {
    expect(app).toContain(
      "path={SPIRAL_ROUTE_ALIASES.discovery[0]} component={AudioCirclesScreen}",
    );
    expect(app).toContain(
      "path={SPIRAL_ROUTE_ALIASES.room[0]} component={AudioCircleRoomScreen}",
    );
  });

  it("the alias components redirect (replace) through the spirals helpers", () => {
    expect(aliasPage).toContain("legacySpiralDiscoveryRedirect(search)");
    expect(aliasPage).toContain("legacySpiralRoomRedirect(params.id, search)");
    expect(aliasPage).toContain("replace");
  });
});
