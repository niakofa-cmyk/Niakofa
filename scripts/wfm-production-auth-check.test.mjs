import { test } from "node:test";
import assert from "node:assert/strict";
import { checkWfmProductionAuth } from "./wfm-production-auth-check.mjs";

function fixture(bundle, html = '<script src="/kids/wfm/assets/index.js"></script>') {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return new Response(String(url).endsWith("/sign-in") ? html : bundle);
    },
  };
}

test("blocks Development configuration and never exposes key contents", async () => {
  const f = fixture('const key = "pk_test_fixtureOnly";');
  const report = await checkWfmProductionAuth(f);
  assert.equal(report.configuration, "blocked");
  assert.equal(report.clerkMode, "development");
  assert.equal(report.playNowVerified, false);
  assert.ok(!JSON.stringify(report).includes("fixtureOnly"));
});

test("Production public key evidence never certifies gameplay or backend parity", async () => {
  const report = await checkWfmProductionAuth(fixture('"pk_live_fixtureOnly"'));
  assert.equal(report.configuration, "public_key_only");
  assert.equal(report.authenticatedGameplay, "not_checked");
  assert.equal(report.playNowVerified, false);
});

test("mixed and missing modes fail closed", async () => {
  assert.equal((await checkWfmProductionAuth(fixture('"pk_live_a";"pk_test_b"'))).clerkMode, "mixed");
  assert.equal((await checkWfmProductionAuth(fixture("no configuration"))).configuration, "blocked");
});

test("uses anonymous GET only, never follows redirects or external script URLs", async () => {
  const f = fixture('"pk_test_fixture"', `
    <script src="https://other.example/assets/auth.js"></script>
    <script src="/api/game/progression"></script>
    <script src="/kids/wfm/assets/index.js"></script>`);
  await checkWfmProductionAuth(f);
  assert.equal(f.calls.length, 2);
  for (const { options } of f.calls) {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, undefined);
    assert.equal(options.headers.cookie, undefined);
  }
});

test("network and non-OK responses are blocked without leaking provider errors", async () => {
  for (const fetchImpl of [
    async () => { throw new Error("sensitive provider detail"); },
    async () => new Response("sensitive provider detail", { status: 503 }),
  ]) {
    const report = await checkWfmProductionAuth({ fetchImpl });
    assert.equal(report.configuration, "blocked");
    assert.ok(!JSON.stringify(report).includes("sensitive"));
  }
});

test("rejects unsafe origins before any request", async () => {
  for (const origin of ["http://example.com", "https://user:password@example.com", "https://example.com/path", "https://example.com/?token=x"]) {
    await assert.rejects(checkWfmProductionAuth({ origin, fetchImpl: () => assert.fail("must not fetch") }));
  }
});

test("limits downloaded bundle sizes", async () => {
  const report = await checkWfmProductionAuth(fixture("x".repeat(8 * 1024 * 1024 + 1)));
  assert.equal(report.configuration, "blocked");
});
