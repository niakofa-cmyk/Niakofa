import { describe, test } from "node:test";
import * as assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  backToAppTarget,
  isMessagesLocation,
  noteLocationChange,
  previousLocation,
  type LocationStorage,
} from "../previous-location";

function memoryStorage(): LocationStorage & { value: string | null } {
  const box = {
    value: null as string | null,
    getItem() {
      return box.value;
    },
    setItem(_key: string, value: string) {
      box.value = value;
    },
  };
  return box;
}

describe("previous location tracking", () => {
  test("records the screen the user came from and returns to it", () => {
    const storage = memoryStorage();
    assert.equal(previousLocation(storage), null);
    assert.equal(backToAppTarget(storage), "/");
    noteLocationChange("/community/exchange", storage);
    assert.equal(previousLocation(storage), "/community/exchange");
    assert.equal(backToAppTarget(storage), "/community/exchange");
  });

  test("preserves query strings from the originating tab", () => {
    const storage = memoryStorage();
    noteLocationChange("/community?tab=exchange&mine=true", storage);
    assert.equal(backToAppTarget(storage), "/community?tab=exchange&mine=true");
  });

  test("entering and moving inside Messages never overwrites the previous screen", () => {
    const storage = memoryStorage();
    noteLocationChange("/community/exchange", storage);
    noteLocationChange("/messages", storage);
    noteLocationChange("/messages?mode=direct&conversation=9", storage);
    noteLocationChange("/diaspora/messages", storage);
    assert.equal(previousLocation(storage), "/community/exchange");
  });

  test("the latest non-Messages screen wins", () => {
    const storage = memoryStorage();
    noteLocationChange("/community/exchange", storage);
    noteLocationChange("/profile", storage);
    assert.equal(backToAppTarget(storage), "/profile");
  });

  test("root map is a valid previous location", () => {
    const storage = memoryStorage();
    noteLocationChange("/community/people", storage);
    noteLocationChange("/", storage);
    assert.equal(previousLocation(storage), "/");
    assert.equal(backToAppTarget(storage), "/");
  });

  test("rejects off-site, auth-loop, and malformed values on write and read", () => {
    const storage = memoryStorage();
    for (const bad of ["https://evil.example/community", "//evil.example", "/login", "/onboarding", "", null, 42]) {
      assert.equal(noteLocationChange(bad, storage), null, String(bad));
    }
    assert.equal(previousLocation(storage), null);
    storage.value = "https://evil.example/community";
    assert.equal(previousLocation(storage), null);
    storage.value = "/messages?mode=direct&conversation=9";
    assert.equal(previousLocation(storage), null);
    assert.equal(backToAppTarget(storage), "/");
  });

  test("isMessagesLocation recognizes both Messages surfaces", () => {
    assert.equal(isMessagesLocation("/messages"), true);
    assert.equal(isMessagesLocation("/messages?mode=hub"), true);
    assert.equal(isMessagesLocation("/diaspora/messages"), true);
    assert.equal(isMessagesLocation("/community/exchange"), false);
    assert.equal(isMessagesLocation("/messagesx"), false);
  });
});

describe("messages back-navigation wiring (source contract)", () => {
  const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

  test("app shell records every location change", () => {
    const app = read("../../App.tsx");
    assert.match(app, /noteLocationChange/);
  });

  test("messages back controls use the previous location, never a hard-coded root", () => {
    const page = read("../../pages/messages.tsx");
    assert.match(page, /backToAppTarget\(\)/);
    assert.doesNotMatch(page, /onClick=\{\(\) => navigate\("\/"\)\}/);
    assert.doesNotMatch(page, /onBackToApp=\{\(\) => navigate\("\/"\)\}/);
  });
});
