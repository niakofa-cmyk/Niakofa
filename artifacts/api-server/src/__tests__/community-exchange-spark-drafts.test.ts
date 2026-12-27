import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  exchangeSparkFeatureUnavailableCode,
  safeExchangeSparkFailureCode,
  singlePublishableExchangeSparkAsset,
} from "../lib/community-exchange-spark-drafts";

const routePath = new URL("../routes/community-exchange-spark-drafts.ts", import.meta.url);
const indexPath = new URL("../routes/index.ts", import.meta.url);

const readyAsset = {
  owner_user_id: 7,
  context_kind: "exchange_spark",
  context_id: 51,
  media_type: "video",
  mime_type: "video/mp4",
  byte_size: 8_000_000,
  duration_ms: 60_000,
  status: "ready",
  variant_key: "media-assets/51/variant.mp4",
  metadata: { signature_validated: true },
};

describe("direct-binary Exchange Spark draft contract", () => {
  it("requires V21, cloud storage, and queue readiness without enabling the feature", () => {
    expect(exchangeSparkFeatureUnavailableCode({
      v21Enabled: false,
      cloudStorageReady: true,
      queueReady: true,
    })).toBe("MEDIA_PLATFORM_DISABLED");
    expect(exchangeSparkFeatureUnavailableCode({
      v21Enabled: true,
      cloudStorageReady: false,
      queueReady: true,
    })).toBe("MEDIA_STORAGE_UNAVAILABLE");
    expect(exchangeSparkFeatureUnavailableCode({
      v21Enabled: true,
      cloudStorageReady: true,
      queueReady: false,
    })).toBe("MEDIA_PROCESSING_UNAVAILABLE");
    expect(exchangeSparkFeatureUnavailableCode({
      v21Enabled: true,
      cloudStorageReady: true,
      queueReady: true,
    })).toBeNull();
  });

  it("allows one owned, validated, ready video variant up to and including 60 seconds", () => {
    expect(singlePublishableExchangeSparkAsset([readyAsset], 7, 51)).toEqual(readyAsset);
    expect(singlePublishableExchangeSparkAsset([readyAsset], 8, 51)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([readyAsset], 7, 52)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([{ ...readyAsset, status: "processing" }], 7, 51)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([{ ...readyAsset, status: "failed" }], 7, 51)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([{ ...readyAsset, duration_ms: 60_001 }], 7, 51)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([{ ...readyAsset, duration_ms: null }], 7, 51)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([{ ...readyAsset, variant_key: null }], 7, 51)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([
      readyAsset,
      { ...readyAsset, id: 52 },
    ], 7, 51)).toBeNull();
    expect(singlePublishableExchangeSparkAsset([], 7, 51)).toBeNull();
  });

  it("rejects long Spark uploads from the inspected duration at completion", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync(new URL("../routes/media-assets-v21.ts", import.meta.url), "utf8");
    expect(route).toMatch(/context_kind === "exchange_spark"[\s\S]{0,200}duration_ms > EXCHANGE_SPARK_MAX_DURATION_MS[\s\S]{0,200}EXCHANGE_SPARK_TOO_LONG/);
  });

  it("returns only safe media failure codes", () => {
    expect(safeExchangeSparkFailureCode("MEDIA_TRANSCODE_FAILED: secret path")).toBe("MEDIA_TRANSCODE_FAILED");
    expect(safeExchangeSparkFailureCode("unstructured worker failure")).toBe("MEDIA_PROCESSING_FAILED");
    expect(safeExchangeSparkFailureCode(null)).toBeNull();
  });

  it("registers owner draft, status, and transactional idempotent publish endpoints", async () => {
    const [route, index, mediaRoute, storage] = await Promise.all([
      fs.readFile(routePath, "utf8"),
      fs.readFile(indexPath, "utf8"),
      fs.readFile(new URL("../routes/media-assets-v21.ts", import.meta.url), "utf8"),
      fs.readFile(new URL("../lib/storage.ts", import.meta.url), "utf8"),
    ]);

    expect(index).toMatch(/communityExchangeSparkDraftsRouter/);
    expect(route).toMatch(/\/community\/exchange\/listings\/:listingId\/sparks\/drafts/);
    expect(route).toMatch(/\/community\/exchange\/sparks\/drafts\/:sparkId/);
    expect(route).toMatch(/\/community\/exchange\/sparks\/drafts\/:sparkId\/publish/);
    expect(route).toMatch(/isMediaPlatformV21Enabled\(\)/);
    expect(route).toMatch(/getStorageReadiness\(\)/);
    expect(route).toMatch(/storage\.cloud_configured && storage\.credentials_present/);
    expect(route).toMatch(/mediaProcessingQueue/);
    expect(route).toMatch(/tx\.update\(exchangeSparksTable\)\.set/);
    expect(route).toMatch(/singlePublishableExchangeSparkAsset\(assets, userId, sparkId\)/);
    expect(route).toMatch(/spark\.status === "published" \|\| spark\.status === "pending"/);
    expect(route).toMatch(/status: "draft"/);
    expect(route).toMatch(/contextKind: "exchange_spark"/);
    expect(mediaRoute).toMatch(/url: `\/api\/media-assets\/\$\{asset\.id\}\/upload`/);
    expect(mediaRoute).toMatch(/req\.body\.length !== asset\.byte_size/);
    expect(mediaRoute).toMatch(/req\.body\.length > MAX_MEDIA_BYTES/);
    expect(mediaRoute).not.toMatch(/getAssetUploadUrl|expires_in_seconds: 900/);
    expect(storage).not.toMatch(/export async function getAssetUploadUrl/);
  });

  it("keeps pre-flag-change drafts readable while gating only a new publish attempt", async () => {
    const route = await fs.readFile(routePath, "utf8");
    const statusRoute = route.slice(
      route.indexOf('"/community/exchange/sparks/drafts/:sparkId"'),
      route.indexOf('"/community/exchange/sparks/drafts/:sparkId/publish"'),
    );
    const publishRoute = route.slice(route.indexOf('"/community/exchange/sparks/drafts/:sparkId/publish"'));

    expect(statusRoute).toMatch(/eq\(exchangeSparksTable\.status, "draft"\)/);
    expect(statusRoute).toMatch(/draft_expires_at/);
    expect(statusRoute).not.toMatch(/featureUnavailableCode\(\)/);
    expect(publishRoute).toMatch(/const code = featureUnavailableCode\(\)/);
    expect(publishRoute).toMatch(/if \(code\) return \{ kind: "unavailable" as const, code \}/);
  });

  it("makes repeat publishes state-idempotent and refuses rejected, expired, or deleted drafts", async () => {
    const route = await fs.readFile(routePath, "utf8");
    const publishRoute = route.slice(route.indexOf('"/community/exchange/sparks/drafts/:sparkId/publish"'));
    const publishedStatusOffset = publishRoute.indexOf('spark.status === "published" || spark.status === "pending"');
    const assetValidationOffset = publishRoute.indexOf("singlePublishableExchangeSparkAsset(assets, userId, sparkId)");

    expect(publishedStatusOffset).toBeGreaterThanOrEqual(0);
    expect(assetValidationOffset).toBeGreaterThan(publishedStatusOffset);
    expect(publishRoute).toMatch(/mediaAssetId: asset\?\.id \?\? null/);
    expect(publishRoute).toMatch(/spark\.status === "deletion_pending"/);
    expect(publishRoute).toMatch(/spark\.status === "rejected"[\s\S]*cannot be published again/);
    expect(publishRoute).toMatch(/spark\.draft_expires_at <= new Date\(\)/);
  });
});