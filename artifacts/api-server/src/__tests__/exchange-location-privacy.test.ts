import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const route = source("../routes/community-exchange.ts");
const feed = route.slice(route.indexOf('router.get("/community/exchange/sparks"'), route.indexOf("function parseRadius"));

describe("Exchange Spark location privacy", () => {
  it("strips every stored coordinate column from listing responses", () => {
    for (const column of ["latitude", "longitude", "geog"]) {
      expect(route).toContain(`key !== "${column}"`);
    }
  });

  it("strips container metadata, including GPS, from transcoded video", () => {
    expect(source("../workers/media-process-worker.ts"))
      .toMatch(/"-y", "-i", input,[^\]]{0,200}"-map_metadata", "-1"[^\]]{0,200}"libx264"/);
  });

  it("takes the viewer position only from the server and returns no coordinates", () => {
    expect(feed).toContain("requireAuth, requireApproved");
    expect(feed).toContain("getExchangeMatchingLocation(userId)");
    expect(feed).not.toMatch(/req\.(query|body)\.(lat|lng|latitude|longitude)/);
    expect(feed).not.toMatch(/\b(latitude|longitude|geog|lat|lng):\s*(row|listing)\./);
  });
});
