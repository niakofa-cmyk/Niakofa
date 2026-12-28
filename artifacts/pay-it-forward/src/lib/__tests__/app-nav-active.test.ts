import { describe, test } from "node:test";
import * as assert from "node:assert";
import {
  isCommunityNavActive,
  isHomeNavActive,
  isPrimaryTabPathActive,
  isResourcesTab,
  logicalPrimaryTab,
} from "../app-nav-active";

describe("shared nav active state", () => {
  test("Home is current on /community, Community is not", () => {
    assert.equal(isHomeNavActive("/community", ""), true);
    assert.equal(isCommunityNavActive("/community", ""), false);
  });

  test("Resources tab replaces Home instead of double-highlighting", () => {
    assert.equal(isResourcesTab("/community", "?tab=resources"), true);
    assert.equal(isHomeNavActive("/community", "?tab=resources"), false);
    assert.equal(isCommunityNavActive("/community", "?tab=resources"), false);
    assert.equal(isResourcesTab("/community", "?section=resources"), true);
    assert.equal(isHomeNavActive("/community", "?tab=exchange"), false);
  });

  test("primary community sections do not also highlight Community", () => {
    for (const path of [
      "/community/moments",
      "/community/people",
      "/community/exchange",
      "/community/exchange/listing/1",
    ]) {
      assert.equal(isCommunityNavActive(path, ""), false, path);
      assert.equal(isHomeNavActive(path, ""), false, path);
    }
  });

  test("other community sub-routes highlight Community only", () => {
    assert.equal(isCommunityNavActive("/community/hubs", ""), true);
    assert.equal(isCommunityNavActive("/community/notifications", ""), true);
    assert.equal(isCommunityNavActive("/profile", ""), false);
    assert.equal(isHomeNavActive("/profile", ""), false);
  });

  test("logical tab: pathname + validated query, exactly one current", () => {
    assert.equal(logicalPrimaryTab("/community", ""), "home");
    assert.equal(logicalPrimaryTab("/community", "?tab=exchange"), "exchange");
    assert.equal(logicalPrimaryTab("/community", "?section=people"), "people");
    assert.equal(logicalPrimaryTab("/community/moments", "?tab=exchange"), "moments");
    assert.equal(logicalPrimaryTab("/community/exchange/listing/1", ""), "exchange");
    assert.equal(logicalPrimaryTab("/community/stories", ""), "moments");
    assert.equal(logicalPrimaryTab("/community", "?tab=resources"), null);
    assert.equal(logicalPrimaryTab("/community/hubs", ""), null);
    assert.equal(logicalPrimaryTab("/community", "?tab=bogus"), "home");
    assert.equal(logicalPrimaryTab("/profile", ""), "profile");
    assert.equal(logicalPrimaryTab("/", ""), null);
    assert.equal(logicalPrimaryTab("/communityXYZ", ""), null);
    assert.equal(logicalPrimaryTab("/profileXYZ", ""), null);
    assert.equal(isPrimaryTabPathActive("/community/exchange", "/community", "?tab=exchange&keep=1"), true);
    assert.equal(isPrimaryTabPathActive("/community", "/community", "?tab=exchange"), false);
  });
});
