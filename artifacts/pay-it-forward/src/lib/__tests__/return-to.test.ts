import { describe, test } from "node:test";
import * as assert from "node:assert";
import { readFileSync } from "node:fs";
import { canonicalizeLegacyDirectMessageUrl, safeReturnTo } from "../return-to";

describe("safeReturnTo", () => {
  test("preserves allowlisted internal path and query", () => {
    assert.equal(safeReturnTo("/messages?mode=direct&conversation=9"), "/messages?mode=direct&conversation=9");
    assert.equal(safeReturnTo("/community?tab=exchange&mine=true"), "/community?tab=exchange&mine=true");
    assert.equal(safeReturnTo("/request/42/track"), "/request/42/track");
    assert.equal(safeReturnTo("/"), "/");
  });

  test("canonicalizes legacy direct-message notification links", () => {
    assert.equal(safeReturnTo("/messages/direct/9"), "/messages?mode=direct&conversation=9");
    assert.equal(canonicalizeLegacyDirectMessageUrl("/messages/direct/123/"), "/messages?mode=direct&conversation=123");
    assert.equal(canonicalizeLegacyDirectMessageUrl("/messages/direct/abc"), null);
    assert.equal(canonicalizeLegacyDirectMessageUrl("/messages?mode=direct&conversation=9"), null);
  });

  test("rejects off-site, protocol-relative, and encoded destinations", () => {
    for (const bad of [
      "https://evil.example/messages",
      "//evil.example/messages",
      "/\\evil.example",
      "javascript:alert(1)",
      "/messages%2fdirect%2f9",
      "/community/../admin",
      "/messages?mode=direct#frag",
      "",
      null,
      undefined,
      42,
    ]) {
      assert.equal(safeReturnTo(bad), null, String(bad));
    }
  });

  test("rejects auth-loop and non-allowlisted routes", () => {
    assert.equal(safeReturnTo("/login"), null);
    assert.equal(safeReturnTo("/login?returnTo=/messages"), null);
    assert.equal(safeReturnTo("/pending-approval"), null);
    assert.equal(safeReturnTo("/onboarding"), null);
    assert.equal(safeReturnTo("/api/users/me"), null);
    assert.equal(safeReturnTo("/kids"), null);
    assert.equal(safeReturnTo("/messagesx"), null);
  });
});

describe("return-to wiring (source contract)", () => {
  const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

  test("app shell captures before login/pending gates and aliases legacy DM links", () => {
    const app = read("../../App.tsx");
    assert.match(app, /captureReturnToFromLocation/);
    assert.match(app, /\/messages\/direct\/:conversationId/);
    const alias = read("../../pages/direct-message-alias.tsx");
    assert.match(alias, /canonicalizeLegacyDirectMessageUrl/);
  });

  test("login consumes only for approved users and keeps it through pending", () => {
    const login = read("../../pages/login.tsx");
    assert.match(login, /consumeReturnTo\(\) \?\? "\/"/);
    assert.match(login, /pending.*denied[\s\S]{0,120}\/pending-approval/);
  });

  test("pending screen forwards approved users to the stored destination", () => {
    const pending = read("../../pages/pending-approval.tsx");
    assert.match(pending, /consumeReturnTo\(\) \?\? "\/"/);
  });

  test("backend notification actionUrls use the canonical messages surface", () => {
    for (const file of ["direct-messages.ts", "direct-call.ts", "content-moderation.ts"]) {
      const source = readFileSync(
        new URL(`../../../../api-server/src/routes/${file}`, import.meta.url),
        "utf8",
      );
      assert.doesNotMatch(source, /actionUrl: `\/messages\/direct\//, file);
      assert.match(source, /actionUrl: `\/messages\?mode=direct&conversation=/, file);
    }
  });
});
