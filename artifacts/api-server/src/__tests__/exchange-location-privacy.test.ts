import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { serializeExchangeRecord } from "../lib/exchange-privacy";
import { coarseExchangeCoordinate } from "../lib/exchange-location";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const route = source("../routes/community-exchange.ts");
const privacy = source("../lib/exchange-privacy.ts");
const location = source("../lib/exchange-location.ts");
const feed = route.slice(route.indexOf('router.get("/community/exchange/sparks"'), route.indexOf("async function isBlockedBetween"));

describe("Exchange Spark location privacy", () => {
  it("strips every stored coordinate column from listing responses", () => {
    for (const column of ["latitude", "longitude", "geog", "lat", "lng"]) {
      expect(privacy).toContain(`key !== "${column}"`);
    }
    expect(route).toContain("serializeExchangeRecord as serializeListing");
  });

  it("removes coordinates at any depth while keeping the rest of the record", () => {
    const created = new Date("2026-12-27T09:00:00.000Z");
    const serialized = serializeExchangeRecord({
      id: 7,
      title: "Bike",
      latitude: 32.7767123,
      longitude: -96.7970456,
      geog: "0101000020E6100000",
      created_at: created,
      media: [{ media_asset_id: 3, lat: 32.7767123, lng: -96.7970456, status: "ready" }],
      dispute: { evidence: { latitude: 32.7767123, note: "met at the library" } },
    });
    expect(serialized).toEqual({
      id: 7,
      title: "Bike",
      created_at: "2026-12-27T09:00:00.000Z",
      media: [{ media_asset_id: 3, status: "ready" }],
      dispute: { evidence: { note: "met at the library" } },
    });
    expect(JSON.stringify(serialized)).not.toContain("32.7767123");
    expect(JSON.stringify(serialized)).not.toContain("-96.7970456");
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

  it("keeps nearby listing coordinates at the existing coarse grid precision", () => {
    expect(coarseExchangeCoordinate(32.7767123)).toBe(32.78);
    expect(coarseExchangeCoordinate(-96.7970456)).toBe(-96.8);
    expect(coarseExchangeCoordinate(null)).toBeNull();

    const listingFeed = route.slice(
      route.indexOf('router.get("/community/exchange/listings"'),
      route.indexOf('router.get("/community/exchange/listings/:id"'),
    );
    expect(listingFeed).toContain("requireAuth, requireApproved");
    expect(listingFeed).toContain("getExchangeMatchingLocation(userId)");
    expect(listingFeed).toContain("exchangeNearbyCondition(");
    expect(listingFeed).toContain("serializeListing");
    expect(listingFeed).toContain(".orderBy(desc(exchangeListingsTable.created_at), desc(exchangeListingsTable.id))");
    expect(listingFeed).not.toContain("distance_miles");
    expect(listingFeed).not.toMatch(/req\.(query|body)\.(lat|lng|latitude|longitude)/);
  });

  it("keeps Spark discovery tied to the linked coarse listing without distance ranking", () => {
    expect(feed).toContain("exchangeNearbyCondition(");
    expect(location).toContain("exchangeListingsTable.geog");
    expect(location).toContain("ST_DWithin");
    expect(feed).toContain(".orderBy(desc(exchangeSparksTable.created_at), desc(exchangeSparksTable.id))");
    expect(feed).not.toContain("distance_miles");
    expect(feed).not.toMatch(/req\.(query|body)\.(lat|lng|latitude|longitude)/);
  });
});
