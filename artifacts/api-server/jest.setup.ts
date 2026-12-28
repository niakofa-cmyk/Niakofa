// Test-only environment boundaries. Workspace secrets must never leak into
// backend verification: a production DATABASE_URL can make mocked suites hit a
// real database, while a production INTERNAL_SECRET can make in-process
// service-auth assertions depend on deployed configuration.
process.env.SESSION_SECRET = "test-session-secret-not-for-production-use-only";
const realLocalMediaRuntime = process.env.COMMUNITY_MEDIA_BROWSER_ACCEPTANCE === "1";
const helperTrackingPrivacyRuntime = process.env.HELPER_TRACKING_PRIVACY_RUNTIME_TEST === "1";
const gratitudePrivacyRuntime = process.env.GRATITUDE_PRIVACY_RUNTIME_TEST === "1";
const authorizationMatrixRuntime = process.env.AUTHZ_MATRIX_RUNTIME_TEST === "1";
const contentModerationMigrationRuntime = process.env.CONTENT_MODERATION_MIGRATION_RUNTIME_TEST === "1";
const contentModerationRuntime = process.env.CONTENT_MODERATION_RUNTIME_TEST === "1";
const communityMediaRuntime = process.env.COMMUNITY_MEDIA_API_RUNTIME_TEST === "1";
const claimRaceRuntime = process.env.REQUEST_CLAIM_RACE_RUNTIME_TEST === "1";
const cancellationRematchRuntime = process.env.REQUEST_CANCELLATION_REMATCH_RUNTIME_TEST === "1";
const strictLocalRuntime = helperTrackingPrivacyRuntime || gratitudePrivacyRuntime
  || authorizationMatrixRuntime || contentModerationMigrationRuntime || contentModerationRuntime;
if (strictLocalRuntime || communityMediaRuntime || claimRaceRuntime || cancellationRematchRuntime) {
  const localDatabaseUrl = claimRaceRuntime
    ? process.env.CLAIM_RACE_RUNTIME_TEST_DATABASE_URL
    : cancellationRematchRuntime
      ? process.env.CANCELLATION_REMATCH_RUNTIME_TEST_DATABASE_URL
      : process.env.DATABASE_URL;
  const databaseUrl = localDatabaseUrl ? new URL(localDatabaseUrl) : null;
  // The community-media CI regression runs against a disposable loopback
  // database with a random port and a niakofa_moments_test_<pid> name, so it
  // cannot meet the exact niakofa_dev:55432 identity the privacy suites use.
  // It still must be loopback-only with a dev/test database name — never a
  // deployed database.
  const databaseName = databaseUrl ? decodeURIComponent(databaseUrl.pathname.slice(1)) : "";
  const loopbackHosts = new Set(["127.0.0.1", "localhost", "::1"]);
  const identityOk = strictLocalRuntime
    ? databaseUrl?.hostname === "127.0.0.1"
      && databaseUrl.port === "55432"
      && databaseName === "niakofa_dev"
    : claimRaceRuntime
      ? databaseUrl?.hostname === "127.0.0.1"
        && /^niakofa_claim_race_test_[A-Za-z0-9_]+$/.test(databaseName)
        && Number(databaseUrl.port) > 1024
        && Number(databaseUrl.port) <= 65535
    : cancellationRematchRuntime
      ? databaseUrl?.hostname === "127.0.0.1"
        && /^niakofa_cancellation_rematch_test_[A-Za-z0-9_]+$/.test(databaseName)
        && Number(databaseUrl.port) > 1024
        && Number(databaseUrl.port) <= 65535
    : !!databaseUrl
      && loopbackHosts.has(databaseUrl.hostname)
      && /(^|[-_])(dev|test)([-_]|$)/i.test(databaseName);
  if (!databaseUrl
    || !["postgres:", "postgresql:"].includes(databaseUrl.protocol)
    || !identityOk) {
    throw new Error(strictLocalRuntime
      ? "The API privacy runtime suites are restricted to local niakofa_dev on 127.0.0.1:55432."
      : claimRaceRuntime
        ? "The claim race runtime suite requires its isolated loopback niakofa_claim_race_test_* database."
      : cancellationRematchRuntime
        ? "The cancellation/rematch runtime suite requires its isolated loopback niakofa_cancellation_rematch_test_* database."
      : "The community media runtime suite requires its disposable loopback test database.");
  }
  process.env.DATABASE_URL = localDatabaseUrl;
  // The browser-acceptance leg exercises the real BullMQ media worker, so it
  // keeps its loopback-only disposable Redis; every other runtime suite
  // must never open a real Redis connection.
  const localRedisUrl = process.env.REDIS_URL ? new URL(process.env.REDIS_URL) : null;
  const keepLoopbackRedis = communityMediaRuntime && realLocalMediaRuntime
    && localRedisUrl?.protocol === "redis:"
    && loopbackHosts.has(localRedisUrl.hostname);
  if (!keepLoopbackRedis) {
    process.env.REDIS_URL = "";
    process.env.REDIS_URLS = "";
  }
  if (authorizationMatrixRuntime) process.env.MEDIA_PLATFORM_V21 = "0";
  if (contentModerationRuntime) process.env.MEDIA_PLATFORM_V21 = "0";
  // Browser acceptance runs the real media platform (the regression script
  // exports MEDIA_PLATFORM_V21=1); forcing it off hides the pending-review
  // Spark surface the browser spec asserts on.
  if (communityMediaRuntime && !realLocalMediaRuntime) process.env.MEDIA_PLATFORM_V21 = "0";
} else if (realLocalMediaRuntime) {
  const localDatabaseUrl = process.env.FAMILY_STORY_RUNTIME_TEST_DATABASE_URL;
  const databaseUrl = localDatabaseUrl ? new URL(localDatabaseUrl) : null;
  const loopbackHosts = new Set(["127.0.0.1", "localhost", "::1"]);
  if (!databaseUrl
    || !["postgres:", "postgresql:"].includes(databaseUrl.protocol)
    || !loopbackHosts.has(databaseUrl.hostname)
    || !/(^|[-_])(dev|test)([-_]|$)/i.test(decodeURIComponent(databaseUrl.pathname.slice(1)))) {
    throw new Error("The real local media browser suite requires its disposable loopback PostgreSQL database.");
  }
  const localRedisUrl = process.env.REDIS_URL ? new URL(process.env.REDIS_URL) : null;
  if (!localRedisUrl
    || localRedisUrl.protocol !== "redis:"
    || !loopbackHosts.has(localRedisUrl.hostname)) {
    throw new Error("The real local media browser suite requires its loopback-only disposable Redis instance.");
  }
  process.env.DATABASE_URL = localDatabaseUrl;
} else {
  process.env.DATABASE_URL = process.env.FAMILY_STORY_RUNTIME_TEST_DATABASE_URL
    ?? "postgresql://test:test@localhost:5432/test";
  // Unit tests must never open a real Redis connection. The explicitly
  // opt-in browser harness above is the only path that keeps its loopback
  // Redis URL so the real BullMQ media worker can process uploaded files.
  process.env.REDIS_URL = "";
  process.env.REDIS_URLS = "";
}
process.env.INTERNAL_SECRET = "test-secret";
// Keep API tests on the co-located Nia boundary even when the workspace has a
// production NIA_SERVICE_URL configured for running workflows.
process.env.NIA_SERVICE_URL = "http://localhost:3001";
