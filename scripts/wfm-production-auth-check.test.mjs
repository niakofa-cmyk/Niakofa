import { test } from "node:test";
import assert from "node:assert/strict";
import { checkWfmProductionAuth } from "./wfm-production-auth-check.mjs";

function fixture(
  bundle,
  html = '<script src="/kids/wfm/assets/index.js"></script>',
  environment = { object: "environment", auth_config: {}, display_config: {} },
  environmentStatus = 200,
) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/v1/environment")) {
        return new Response(JSON.stringify(environment), { status: environmentStatus });
      }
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
  assert.equal(report.clerkEnvironment.status, "reachable");
  assert.equal(report.authenticatedGameplay, "not_checked");
  assert.equal(report.playNowVerified, false);
});

test("blocks Production keys when the live proxy rejects the host and redacts messages", async () => {
  const f = fixture('"pk_live_fixtureOnly"', undefined, {
    errors: [{ code: "host_invalid", message: "private diagnostic" }],
  }, 400);
  const report = await checkWfmProductionAuth(f);
  assert.equal(report.configuration, "blocked");
  assert.deepEqual(report.clerkEnvironment, {
    status: "blocked", httpStatus: 400, errorCode: "host_invalid",
  });
  assert.ok(!JSON.stringify(report).includes("private diagnostic"));
  const call = f.calls.at(-1);
  assert.equal(call.options.headers.Origin, "https://niakofa.com");
  assert.equal(call.options.method, "GET");
  assert.equal(call.options.redirect, "error");
  assert.equal(call.options.headers.authorization, undefined);
  assert.equal(call.options.headers.cookie, undefined);
});

test("a successful HTTP status with a wrong environment body still blocks release", async () => {
  for (const environment of [{}, { object: "environment" }, { errors: [] }]) {
    const report = await checkWfmProductionAuth(fixture('"pk_live_fixture"', undefined, environment));
    assert.equal(report.configuration, "blocked");
    assert.equal(report.clerkEnvironment.errorCode, "unexpected_response");
  }
});

test("environment network failures and oversized responses fail closed", async () => {
  for (const response of ["network", "oversized", "invalid JSON"]) {
    const f = fixture('"pk_live_fixture"');
    const publicFetch = f.fetchImpl;
    f.fetchImpl = async (url, options) => {
      if (!String(url).endsWith("/v1/environment")) return publicFetch(url, options);
      if (response === "network") throw new Error("private network detail");
      return new Response(response === "oversized" ? "x".repeat(512 * 1024 + 1) : "<html>");
    };
    const report = await checkWfmProductionAuth(f);
    assert.equal(report.configuration, "blocked");
    assert.equal(report.clerkEnvironment.errorCode, "unavailable");
    assert.ok(!JSON.stringify(report).includes("private network detail"));
  }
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
