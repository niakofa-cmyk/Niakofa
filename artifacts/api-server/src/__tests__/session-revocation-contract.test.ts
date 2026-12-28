import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const authPath = new URL("../middlewares/auth.ts", import.meta.url);
const usersPath = new URL("../routes/users.ts", import.meta.url);
const wsHubPath = new URL("../lib/ws-hub.ts", import.meta.url);
const poolPath = new URL("../routes/pool.ts", import.meta.url);
const driftPath = new URL("../lib/ledger-stripe-drift.ts", import.meta.url);

describe("session revocation and spendable pool reconciliation contracts", () => {
  it("enforces token_version on every requireAuth route, not only approved routes", async () => {
    const auth = await fs.readFile(authPath, "utf8");
    const requireAuth = auth.slice(auth.indexOf("export async function requireAuth"), auth.indexOf("/**", auth.indexOf("export async function requireAuth") + 10));

    expect(requireAuth).toMatch(/usersTable\.token_version/);
    expect(requireAuth).toMatch(/req\.authenticatedTokenVersion !== user\.token_version/);
    expect(requireAuth).toMatch(/error_code: "TOKEN_REVOKED"/);
  });

  it("keeps logout as a server-side token-version revocation", async () => {
    const [auth, users, wsHub] = await Promise.all([
      fs.readFile(authPath, "utf8"),
      fs.readFile(usersPath, "utf8"),
      fs.readFile(wsHubPath, "utf8"),
    ]);

    expect(auth).toMatch(/export async function requireAuth/);
    expect(users).toMatch(/POST \/users\/:id\/logout — revoke every token/);
    expect(users).toMatch(/set\(\{ token_version: sql`\$\{usersTable\.token_version\} \+ 1` \}\)/);
    expect(wsHub).toMatch(/usersTable\.token_version/);
    expect(wsHub).toMatch(/tokenVersion !== undefined && tokenVersion === currentUser\.token_version/);
  });

  it("never mounts requireAdmin without requireAuth (revoked admin tokens must fail)", async () => {
    // parseAuth only verifies signature/expiry; token_version revocation
    // lives in requireAuth. A requireAdmin-only route (the pool Stripe
    // reconciliation routes were exactly this) accepted revoked admin
    // tokens, including on the money-recording repair POST.
    const routesDir = new URL("../routes/", import.meta.url);
    const files = (await fs.readdir(routesDir)).filter((f) => f.endsWith(".ts"));
    const offenders: string[] = [];
    for (const file of files) {
      const source = await fs.readFile(new URL(file, routesDir), "utf8");
      for (const match of source.matchAll(/router\.(?:get|post|patch|put|delete)\(/g)) {
        const head = source.slice(match.index, match.index + 400).split("async")[0] ?? "";
        if (head.includes("requireAdmin") && !head.includes("requireAuth")) {
          offenders.push(`${file}: ${head.slice(0, 120).replace(/\s+/g, " ")}`);
        }
      }
    }
    expect(offenders).toEqual([]);

    // Defense in depth: requireAdmin itself re-checks token_version.
    const authz = await fs.readFile(new URL("../middlewares/authz.ts", import.meta.url), "utf8");
    const requireAdmin = authz.slice(authz.indexOf("export function requireAdmin"));
    expect(requireAdmin).toMatch(/token_version: usersTable\.token_version/);
    expect(requireAdmin).toMatch(/req\.authenticatedTokenVersion !== user\.token_version/);
    expect(requireAdmin).toMatch(/error_code: "TOKEN_REVOKED"/);
  });

  it("suspended/banned admins lose admin access and sessions on suspension", async () => {
    // Suspension flips is_suspended without clearing is_admin, and
    // requireAuth only checks token_version — so a suspended admin kept
    // full admin powers, and any suspended user kept requireAuth-only
    // routes, until token expiry unless suspension revokes sessions.
    const [authz, users, adminAnalytics] = await Promise.all([
      fs.readFile(new URL("../middlewares/authz.ts", import.meta.url), "utf8"),
      fs.readFile(usersPath, "utf8"),
      fs.readFile(new URL("../routes/admin-analytics.ts", import.meta.url), "utf8"),
    ]);
    const requireAdmin = authz.slice(authz.indexOf("export function requireAdmin"));
    expect(requireAdmin).toMatch(/is_suspended: usersTable\.is_suspended/);
    expect(requireAdmin).toMatch(/deletion_status: usersTable\.deletion_status/);
    expect(requireAdmin).toMatch(/user\.is_suspended/);
    expect(requireAdmin).toMatch(/user\.deletion_status !== "active"/);
    // Ban, moderation suspend, and admin suspend all bump token_version.
    expect(users).toMatch(/suspended_reason: "Banned by admin", token_version:/);
    expect(users).toMatch(/"Suspended by admin", helper_mode_active: false, token_version:/);
    const suspend = adminAnalytics.slice(adminAnalytics.indexOf('"/admin/users/:id/suspend"'));
    expect(suspend.slice(0, 900)).toMatch(/token_version: sql`\$\{usersTable\.token_version\} \+ 1`/);
  });

  it("pending/denied admins keep no admin powers anywhere", async () => {
    // Approval denial flips approval_status without clearing is_admin, and
    // toggle-admin can grant is_admin before account approval. requireAdmin
    // checked suspension/standing but not approval_status, and manual
    // is_admin checks in core routes (exact request coordinates, other
    // people's messages/attachments, helper approvals, business record,
    // hub media, deferred-area admin reads) checked nothing at all — a
    // pending/denied admin bypassed the approval queue entirely.
    const [authz, requests, businesses, users, hubFeed, launchGate] = await Promise.all([
      fs.readFile(new URL("../middlewares/authz.ts", import.meta.url), "utf8"),
      fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8"),
      fs.readFile(new URL("../routes/businesses.ts", import.meta.url), "utf8"),
      fs.readFile(usersPath, "utf8"),
      fs.readFile(new URL("../routes/community-hub-feed.ts", import.meta.url), "utf8"),
      fs.readFile(new URL("../middlewares/launch-gate.ts", import.meta.url), "utf8"),
    ]);
    const requireAdmin = authz.slice(authz.indexOf("export function requireAdmin"));
    expect(requireAdmin).toMatch(/approval_status: usersTable\.approval_status/);
    expect(requireAdmin).toMatch(/user\.approval_status !== "approved"/);
    for (const source of [requests, businesses, users, hubFeed, launchGate]) {
      expect(source).toMatch(/isActiveApprovedAdmin\(/);
      expect(source).not.toMatch(/\?\.is_admin( === true)?[) ]/);
    }
  });

  it("password reset cannot mint a session for a suspended/banned account", async () => {
    // Reset completion issues a fresh token (and bumps token_version), so
    // without a standing check it bypassed both the login suspension block
    // and the session revocation suspension performs.
    const users = await fs.readFile(usersPath, "utf8");
    const reset = users.slice(
      users.indexOf('router.post(["/users/set-initial-password"'),
      users.indexOf('router.post("/users/:id/change-password"'),
    );
    const standingAt = reset.indexOf("user.is_suspended");
    const mintAt = reset.indexOf("signTokenById(updated.id");
    expect(standingAt).toBeGreaterThan(-1);
    expect(reset).toMatch(/user\.trust_score <= -1/);
    expect(reset).toMatch(/user\.deletion_status !== "active"/);
    expect(reset).toMatch(/error_code: "ACCOUNT_SUSPENDED"/);
    // The check (and code consumption) must precede password update + token.
    expect(standingAt).toBeLessThan(reset.indexOf("bcrypt.hash(new_password"));
    expect(standingAt).toBeLessThan(mintAt);
  });

  it("requireAuth and WS registration reject suspended/banned accounts outright", async () => {
    // Suspension bumps token_version now, but tokens issued before that
    // revocation existed keep a matching version for up to 30 days.
    // requireAuth (every authenticated HTTP route) and WS registration
    // (targeted realtime events) must check standing directly, mirroring
    // requireAdmin — not rely on the bump alone.
    const [auth, wsHub] = await Promise.all([
      fs.readFile(authPath, "utf8"),
      fs.readFile(wsHubPath, "utf8"),
    ]);
    const requireAuth = auth.slice(
      auth.indexOf("export async function requireAuth"),
      auth.indexOf("/**", auth.indexOf("export async function requireAuth") + 10),
    );
    expect(requireAuth).toMatch(/is_suspended: usersTable\.is_suspended/);
    expect(requireAuth).toMatch(/deletion_status: usersTable\.deletion_status/);
    expect(requireAuth).toMatch(/user\.is_suspended/);
    expect(requireAuth).toMatch(/user\.trust_score <= -1/);
    expect(requireAuth).toMatch(/error_code: "ACCOUNT_SUSPENDED"/);
    expect(wsHub).toMatch(/is_suspended: usersTable\.is_suspended/);
    expect(wsHub).toMatch(/inGoodStanding/);
  });

  it("keeps platform balance diagnostics separate from pool transaction reconciliation", async () => {
    const [pool, drift] = await Promise.all([
      fs.readFile(poolPath, "utf8"),
      fs.readFile(driftPath, "utf8"),
    ]);

    const endpoint = pool.slice(pool.indexOf('router.get("/admin/pool/stripe-balance"'));
    expect(endpoint).toMatch(/comparison_comparable: false/);
    expect(endpoint).toMatch(/account_level_difference: accountLevelDifference/);
    expect(endpoint).not.toMatch(/driftAlert|drift_alert/);
    expect(endpoint).toMatch(/stripe_total: available \+ pending/);
    expect(drift).toMatch(/scanRecentPoolContributions/);
    expect(drift).toMatch(/missing_financial_event_count/);
    expect(drift).not.toMatch(/stripe\.balance\.retrieve/);
  });
});