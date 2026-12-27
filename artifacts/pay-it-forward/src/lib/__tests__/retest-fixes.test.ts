import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p: string) => fs.readFileSync(path.join(__dirname, "../..", p), "utf8");
describe("live retest fixes", () => {
  test("Home copy says Community, not Hub", () => {
    assert.match(read("components/community/CommunityHomeView.tsx"), /Loading your Community/);
    assert.doesNotMatch(read("components/community/CommunityHomeView.tsx"), /Loading your Hub/);
    assert.match(read("components/community/HubCommunityFeedPanel.tsx"), /Your Community has no posts/);
  });
  test("Create Exchange Spark uses inline 60s composer, not Moments", () => {
    const sparks = read("components/community/CommunityExchangeSparks.tsx");
    assert.match(sparks, /href="#exchange-spark-composer"/);
    assert.doesNotMatch(sparks, /\/community\/moments\?composer=1/);
    assert.match(sparks, /60 seconds or shorter/);
    assert.match(read("components/community/CommunityExchangeSparkComposer.tsx"), /id="exchange-spark-composer"/);
  });
  test("Moments full-bleed reserves dock height", () => {
    assert.match(read("components/community/community-moments-experience.css"), /\.nia-moments--fullbleed \{\n  inset: 0 0 calc\(4\.9rem/);
  });
  test("Exchange defaults to account city, shell place matches", () => {
    const exchange = read("components/community/CommunityExchangeView.tsx");
    assert.match(exchange, /accountCity \|\| "Fort Worth"/);
    assert.match(exchange, /useState\(false\)/);
    assert.match(read("components/community/CommunitySocialShell.tsx"), /placeLabel/);
  });
});
