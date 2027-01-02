import { isFeatureEnabled } from "../lib/launch-flags";
import { Router, type Response } from "express";
import { tierHistoryWithoutLeaderBonus } from "../lib/leader-tier";
import { prepareExchangeAccountDeletion } from "../lib/exchange-account-lifecycle";
import bcrypt from "bcryptjs";
import { db, usersTable, requestsTable, transactionsTable, scheduledPaymentsTable, userSettingsTable, paymentTransactionsTable, helperAvailabilityTable, diasporaHubPledgesTable, pushSubscriptionsTable, mediaAssetsTable, exchangeSparksTable, niaConversationsTable, niaMemoriesTable } from "@workspace/db";
import { eq, and, or, sql, inArray } from "drizzle-orm";
import {
  GetUserParams,
  UpdateUserParams,
  UpdateUserBody,
  UpdateUserLocationParams,
  UpdateUserLocationBody,
  UpdateHelperModeParams,
  UpdateHelperModeBody,
  RegisterUserBody,
  MakePledgePaymentParams,
  MakePledgePaymentBody,
  CreateScheduledPaymentParams,
  CreateScheduledPaymentBody,
  GetScheduledPaymentsParams,
} from "@workspace/api-zod";
import { broadcast, disconnectUserSockets, sendToUsers } from "../lib/ws-hub";
import { exactLocationTargets, TRACKING_ACTIVE_STATUSES } from "../lib/helper-tracking";
import { authLimiter, gpsLimiter, adminLimiter } from "../middlewares/rate-limit";
import { requireAuth, requireApproved } from "../middlewares/auth";
import { requireOwnership, requireAdmin, resolveMeParam } from "../middlewares/authz";
import { isActiveApprovedAdmin } from "../lib/admin-standing";
import { signTokenById } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { isIanaTimeZone } from "../lib/timezone";
import { requestSelect } from "../lib/request-select";
import {
  canAutoCreateCommunityFromLocation,
  decideVerifiedCommunityAssignment,
  getDefaultCommunityId,
  resolveCommunityFromFreshLocation,
} from "../lib/community-pool";
import { isValidSpiritAnimal, withSpiritAnimal } from "../lib/spirit-animal";
import {
  isValidMiles,
  isValidPreferredLanguage,
  SERVICE_RADIUS_MILES,
  MAX_TRAVEL_MILES,
} from "../lib/settings-validation";
import { normalizeHelperSkills } from "../lib/helper-skills";
import {
  generatePasswordResetCode,
  hashPasswordResetCode,
  passwordResetCodeMatches,
  resetCodeAttemptsReached,
} from "../lib/password-reset-code";
import { accountHasPasswordHash, invalidLoginFailure, INVALID_LOGIN_STATUS } from "../lib/login-failure";
import { deriveCityFromCoords } from "../lib/registration-location";
import { isProfileLookupHidden } from "../lib/profile-visibility";
import { getAccountLabels } from "../lib/account-labels";
import { blockedUserIdsAgainst, isBlockedBetween } from "../lib/user-blocks";
import { isExactCentAmount, isValidPledgePaymentAmount } from "../lib/money-amounts";
import { toParticipantRequest } from "../lib/request-participant-public";
import { CURRENT_TOS_VERSION, validateTosAcceptance } from "../lib/tos-waiver";
import {
  normalizeHelperProfile,
  normalizeHelperQualifications,
  normalizeHelperSocialLinks,
} from "../lib/helper-profile";

const RESERVED_USERNAMES = new Set(["admin", "niakofa", "support", "help", "root", "system"]);

type SensitiveUserFields = {
  password_hash?: unknown;
  password_reset_code?: unknown;
  password_reset_expires_at?: unknown;
  password_reset_attempts?: unknown;
  google_id?: unknown;
  is_disposable_test_account?: unknown;
};

function stripSensitiveUserFields<T extends SensitiveUserFields>(user: T) {
  const {
    password_hash: _passwordHash,
    password_reset_code: _passwordResetCode,
    password_reset_expires_at: _passwordResetExpiresAt,
    password_reset_attempts: _passwordResetAttempts,
    google_id: _googleId,
    is_disposable_test_account: _disposableTestAccount,
    ...safeUser
  } = user;
  return safeUser;
}

/** Attach the settings-stored spirit animal to a session user payload. */
async function sessionUser<T extends { id: number }>(safeUser: T) {
  const [settings] = await db
    .select({ spirit_animal: userSettingsTable.spirit_animal })
    .from(userSettingsTable)
    .where(eq(userSettingsTable.user_id, safeUser.id))
    .limit(1);
  // Account labels (spec 2027-01-02, slice A): every session payload
  // carries the account's kind/roles/markers from the one source of
  // truth, so the owner's own profile renders the same labels everyone
  // else sees. Labels are descriptive only — never standing or priority.
  return {
    ...withSpiritAnimal(safeUser, settings?.spirit_animal),
    account_labels: await getAccountLabels(safeUser.id),
  };
}

const VALID_LOCATION_MARKER_STYLES = ["puck", "spirit"] as const;
function isValidLocationMarkerStyle(value: unknown): value is typeof VALID_LOCATION_MARKER_STYLES[number] {
  return typeof value === "string" &&
    (VALID_LOCATION_MARKER_STYLES as readonly string[]).includes(value);
}

// ── Per-account login attempt tracking ────────────────────────────────────────
// Guards against distributed brute-force attacks where a single account is
// targeted from many IPs, bypassing the IP-based authLimiter above.
// IP rate-limiting (authLimiter) blocks high-volume spray attacks; this adds
// a per-account layer for low-and-slow attacks from rotating IPs.
//
// Thresholds (gentler than the NIST SP 800-63B minimum of ≥10 before lockout,
// to minimize friction for legitimate typos while still blocking automation):
//   ≥ 5 wrong attempts  → 30-second cooldown
//   ≥ 10 wrong attempts → 5-minute lockout
//   ≥ 15 wrong attempts → 30-minute lockout (≈ 3 attempts/hour ceiling)
//
// Implementation: in-memory Map keyed by user.id.
// For multi-instance production deployments, replace with Redis INCR+EXPIRE
// on keys like `login:fail:${userId}` for shared cross-instance state.
interface LoginAttemptRecord { count: number; lockedUntil: number; resetAt: number; }
const _loginAttempts = new Map<number, LoginAttemptRecord>();

function _getAttempts(uid: number): LoginAttemptRecord {
  const rec = _loginAttempts.get(uid);
  return (!rec || Date.now() > rec.resetAt) ? { count: 0, lockedUntil: 0, resetAt: 0 } : rec;
}
function _recordFailedAttempt(uid: number): { retryAfterSec: number } {
  const now = Date.now();
  const rec = _getAttempts(uid);
  const count = rec.count + 1;
  const retrySec = count >= 15 ? 30 * 60 : count >= 10 ? 5 * 60 : count >= 5 ? 30 : 0;
  _loginAttempts.set(uid, {
    count,
    // Only extend the lock, never shorten it (monotonically increasing)
    lockedUntil: retrySec > 0 ? now + retrySec * 1000 : (rec.lockedUntil ?? 0),
    resetAt: now + 60 * 60 * 1000, // auto-clear after 1 hour
  });
  return { retryAfterSec: retrySec };
}
function _clearAttempts(uid: number) { _loginAttempts.delete(uid); }
// Prune expired records every 10 minutes — prevents unbounded Map growth
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _loginAttempts) if (now > v.resetAt) _loginAttempts.delete(k);
}, 10 * 60 * 1000).unref(); // .unref() prevents this timer from keeping the process alive

const router = Router();

function normalizeUsername(value: unknown) {
  const handle = String(value ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(handle) || RESERVED_USERNAMES.has(handle)) return "";
  return handle;
}

router.get("/users/register", (_req, res) => {
  res.json({ message: "Use POST /api/users/register" });
});

router.post("/users/login", authLimiter, async (req, res) => {
  const { email, password } = req.body as { email: string; password: string };
  if (!email) return res.status(400).json({ error: "Email required" });
  if (!password) return res.status(400).json({ error: "Password required" });
  // Use sql`lower()` for case-insensitive matching — the eq() operator performs
  // a byte-level comparison that would miss "Bob@Example.com" vs "bob@example.com"
  // if somehow a mixed-case email ended up in the DB (legacy data, direct inserts).
  // lower() guarantees we always find the account regardless of stored casing.
  const [user] = await db
    .select()
    .from(usersTable)
    .where(sql`lower(${usersTable.email}) = ${email.trim().toLowerCase()}`)
    .limit(1);
  if (!user) return res.status(INVALID_LOGIN_STATUS).json(invalidLoginFailure());

  // Accounts with no password_hash — legacy accounts created before
  // password auth, and Google-only (OAuth) accounts — cannot verify a
  // password at all. They used to get two distinct 403 error_codes here,
  // before any proof of possession, which told anyone who knew an email
  // address that an account existed and how it signs in (account
  // enumeration). They now get the exact same generic 401 as an unknown
  // email or a wrong password (see lib/login-failure). The owners are
  // not locked out: Continue with Google still works for OAuth
  // accounts, and Forgot password → set-initial-password works for both
  // shapes, with identity proven by the emailed code.
  if (!accountHasPasswordHash(user)) {
    return res.status(INVALID_LOGIN_STATUS).json(invalidLoginFailure());
  }

  // Per-account lockout: checked BEFORE bcrypt.compare (expensive hash) so
  // locked accounts are rejected instantly without doing CPU-intensive work
  // for the attacker. Lockout state is separate from the IP-based authLimiter —
  // both layers must be satisfied for a login to proceed.
  const attemptRec = _getAttempts(user.id);
  if (attemptRec.lockedUntil > Date.now()) {
    const waitSec = Math.ceil((attemptRec.lockedUntil - Date.now()) / 1000);
    const waitLabel = waitSec < 60 ? `${waitSec} seconds` : `${Math.ceil(waitSec / 60)} minutes`;
    return res.status(429).json({
      error: `Too many failed sign-in attempts. Please wait ${waitLabel} and try again, or use "Forgot password?" to reset it.`,
      error_code: "ACCOUNT_LOCKED",
      retry_after_sec: waitSec,
    });
  }

  const passwordMatches = await bcrypt.compare(password, user.password_hash);
  if (!passwordMatches) {
    const { retryAfterSec } = _recordFailedAttempt(user.id);
    const hint = retryAfterSec > 0
      ? ` Account temporarily locked for ${retryAfterSec < 60 ? retryAfterSec + "s" : Math.ceil(retryAfterSec / 60) + " min"} — use "Forgot password?" to bypass.`
      : "";
    return res.status(401).json({ error: `Invalid email or password.${hint}` });
  }

  // Suspended status is revealed only after correct password, so anonymous
  // callers cannot enumerate accounts or their standing (generic 401 above).
  if (user.is_suspended) {
    return res.status(403).json({
      error: "Your account has been suspended. Please contact support@niakofa.com.",
      error_code: "ACCOUNT_SUSPENDED",
    });
  }

  _clearAttempts(user.id); // successful login — reset the failure counter
  const token = signTokenById(user.id, user.token_version);
  const safeUser = stripSensitiveUserFields(user);
  return res.json({ user: await sessionUser(safeUser), token });
});

router.post("/users/register", authLimiter, async (req, res) => {
  const parsed = RegisterUserBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  // All fields now validated by the Zod schema (password min-8, tos_accepted boolean,
  // account_type enum) — raw-body bypass removed (was BUG-CRIT-01 workaround).
  const {
    name, email, avatar_url, is_helper, neighborhood,
    password,
    tos_accepted,
    account_type: rawAccountType,
    organization_name,
    organization_description,
    lat,
    lng,
  } = parsed.data;

  // "business" and "sponsor" are valid self-reported account types the
  // frontend presents in the Join form. They require admin review before
  // the account can be used for their intended purpose.  The Zod enum
  // already restricts the value, but fall back to "individual" defensively.
  const account_type = rawAccountType ?? "individual";

  // Server-side ToS enforcement — the frontend gates this too, but defence-in-depth
  // prevents bypasses via direct API calls. tos_accepted must be explicitly true.
  if (tos_accepted !== true) {
    return res.status(400).json({ error: "You must accept the Terms of Service to create an account" });
  }

  // Normalize email to lowercase before any DB operations.
  // login() always lowercases the input — if we store mixed-case here, users
  // who register as "Bob@Example.com" can never log in because login searches
  // for "bob@example.com" and finds nothing.
  const normalizedEmail = email.trim().toLowerCase();

  const existing = await db.select().from(usersTable).where(sql`lower(${usersTable.email}) = ${normalizedEmail}`).limit(1);
  if (existing.length > 0) {
    // BUG-C01: Never return an existing user row to an arbitrary registrant — leaks PII.
    return res.status(409).json({ error: "An account with that email already exists. Please sign in instead." });
  }

  // bcrypt hash is AFTER validation so we only pay the cost for valid attempts.
  const password_hash = await bcrypt.hash(password, 12);

  // POLICY: ALL new accounts start as approval_status='pending' regardless of
  // account_type. Every person who registers — whether individual, organization,
  // business, or sponsor — must be explicitly approved by an admin before they
  // can use the app. This:
  //   1. Keeps the community safe (admin vets every account).
  //   2. Allows the admin to review applications in the Admin → Users tab.
  //   3. Shows the user a "pending approval" screen until they're approved.
  //   4. Prevents spam/bot accounts from immediately accessing the platform.
  // Admins approve via PATCH /api/admin/accounts/:id/approval.
  // The pending-approval screen (pages/pending-approval.tsx) gives users a
  // "Check My Status" button that polls /api/users/me so they get unblocked
  // as soon as the admin acts.
  const approval_status = "pending";

  // Assign every new user to a real community row (defaults to the seeded
  // "Tarrant County" pool, or whichever community an admin has designated via
  // system_settings.default_community_id). Previously community_id was never
  // set anywhere, so every user fell into the NULL/global bucket and the
  // per-community pool-health-ratio wage multiplier in community-pool.ts
  // never actually differentiated anything. A lookup failure here must never
  // block registration — fall back to null (legacy global bucket) exactly
  // like before this change.
  const defaultCommunityId = await getDefaultCommunityId().catch(() => null);
  // A fresh location is authoritative for initial community assignment. A
  // verified county gets its own community row; an incomplete/unmatched
  // location stays unassigned instead of inheriting an admin default.
  let community_id = defaultCommunityId;
  let registrationCity: string | null = null;
  if (lat != null && lng != null) {
    try {
      // New accounts are "pending" until an admin approves them, so a
      // registration fix may resolve to an EXISTING community but must not
      // auto-create a pool row pre-approval; creation happens on the first
      // location ping after approval.
      community_id = await resolveCommunityFromFreshLocation({
        currentCommunityId: defaultCommunityId,
        lat,
        lng,
      }, { createIfMissing: false });
    } catch (err) {
      logger.warn({ err }, "registration community geocoding unavailable — using global bucket");
      community_id = null;
    }
    // L1: persist the fix and the city it resolves to (the geocode above
    // is cached, so this is a cache hit). Previously both were discarded
    // after community assignment, leaving located users "City not listed".
    registrationCity = await deriveCityFromCoords(lat, lng);
  }

  const [user] = await db.insert(usersTable).values({
    name, email: normalizedEmail,
    password_hash,
    avatar_url: avatar_url ?? null,
    is_helper: is_helper ?? false,
    neighborhood: neighborhood ?? null,
    account_type,
    // Layer 1 kind (spec 2027-01-02): only "business" is a kind the
    // signup intake can prove; "sponsor" is a role earned through the
    // sponsor flow, and charity/church kinds are set by admin review.
    account_kind: account_type === "business" ? "business" : "member",
    organization_name: ["organization", "business", "sponsor"].includes(account_type) ? (organization_name ?? null) : null,
    organization_description: ["organization", "business", "sponsor"].includes(account_type) ? (organization_description ?? null) : null,
    approval_status,
    community_id,
    ...(lat != null && lng != null
      ? { lat, lng, location_updated_at: new Date(), city: registrationCity }
      : {}),
  }).returning();
  const token = signTokenById(user.id, user.token_version);
  // Strip all sensitive fields (zip-file fix BUG-SEC-01 extended to register).
  const safeUser = stripSensitiveUserFields(user);

  // ── Post-registration side-effects (non-blocking) ─────────────────────────
  // ALL new registrations now require admin approval, so always notify the
  // admin via WS so the "Pending Account Approvals" card in the Admin Users
  // tab updates in real-time without a manual page refresh.
  broadcast({
    type: is_helper ? "new_helper_application" : "new_account_pending",
    payload: {
      user_id: user.id,
      name: user.name,
      account_type,
      is_helper: user.is_helper,
      created_at: user.created_at,
    },
  });

  // Send welcome email (non-blocking — failures must never break registration)
  import("../lib/mailer.js").then(({ sendAlertEmail }) => {
    const subject = approval_status === "pending"
      ? `Welcome to Niakofa, ${user.name}! Your application is under review`
      : `Welcome to Niakofa, ${user.name}! You're all set 💙`;
    const pendingNote = approval_status === "pending"
      ? `\n\nYour ${account_type} account is currently under admin review. We'll let you know once it's approved.`
      : "";
    sendAlertEmail({
      to: user.email,
      subject,
      title: "Welcome to Niakofa",
      body: `Hi ${user.name},\n\nThank you for joining Niakofa — a community where neighbors help neighbors and Pay It Forward pledges are optional.\n\nYou can now sign in to request help, offer your skills, and connect with your community.${pendingNote}\n\nWith community love,\nThe Niakofa Team`,
    }).catch(err => logger.warn({ err }, "sendAlertEmail: non-critical side effect failed — continuing"));
  }).catch(err => logger.warn({ err }, "sendAlertEmail: non-critical side effect failed — continuing"));

  return res.status(201).json({ user: await sessionUser(safeUser), token });
});

// POST /users/request-password-reset — emails a 6-digit code, used both for
// the legacy-account "set your first password" flow (accounts with no
// password_hash reach it via "Forgot password?" — /users/login no longer
// identifies them, see lib/login-failure) and as a general
// forgot-password flow. BUG-CRIT-02: this endpoint was called by the
// frontend but never existed server-side at all — every "returning user"
// whose account predates password auth got a 404 here and never received an
// email, with no way to ever log in again. Always returns 200 regardless of
// whether the email exists, to avoid leaking which emails are registered.
// Registered under two paths: /users/request-password-reset is the
// original path name; /users/forgot-password is what login.tsx's general
// "Forgot password?" link calls. Both need the exact same behavior, so
// one handler serves both instead of drifting into two copies.
router.post(["/users/request-password-reset", "/users/forgot-password"], authLimiter, async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email) return res.status(400).json({ error: "Email required" });

  // sql`lower()` for case-insensitive matching — same as login() for consistency
  const [user] = await db.select().from(usersTable).where(sql`lower(${usersTable.email}) = ${email.trim().toLowerCase()}`).limit(1);
  if (user) {
    // CSPRNG code; only its keyed HMAC digest is stored (see
    // lib/password-reset-code) — the plaintext travels only in the email.
    const code = generatePasswordResetCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes
    await db.update(usersTable)
      // A fresh code gets a fresh attempt budget (persistent counter,
      // migration 0209 — survives API restarts, unlike the old Map).
      .set({ password_reset_code: hashPasswordResetCode(code), password_reset_expires_at: expiresAt, password_reset_attempts: 0 })
      .where(eq(usersTable.id, user.id));

    const smtpConfigured = Boolean(process.env["SMTP_USER"]);
    // DEV MODE only: explicit allowlist — only "development" or "test" envs.
    // Never "not production", which would fire if NODE_ENV is unset in prod.
    const isDevEnv = process.env["NODE_ENV"] === "development" || process.env["NODE_ENV"] === "test";
    const useDevFallback = !smtpConfigured && isDevEnv;

    // Log the code ONLY in dev/test environments where SMTP is not configured.
    // In production, codes must travel exclusively via the email delivery path —
    // logging them would leak active credentials into server log infrastructure.
    if (useDevFallback) {
      logger.warn(
        { email: user.email, user_id: user.id },
        `\n${"─".repeat(60)}\n  [DEV MODE] PASSWORD RESET CODE for ${user.email}\n  Code: ${code}  (expires in 15 min)\n  Configure SMTP_HOST/SMTP_USER/SMTP_PASS for real email delivery.\n${"─".repeat(60)}`
      );
    } else {
      // In production, log only the fact that a code was generated — never the code itself.
      logger.info({ email: user.email, user_id: user.id }, "password-reset: code generated and will be emailed");
    }

    const { sendAlertEmail } = await import("../lib/mailer.js");
    await sendAlertEmail({
      to: user.email,
      subject: "Your Niakofa sign-in code",
      title: "Your sign-in code",
      body: `Hi ${user.name}, use this code to finish setting up sign-in on Niakofa: <strong style="font-size:24px;letter-spacing:4px">${code}</strong><br><br>This code expires in 15 minutes. If you didn't request this, you can ignore this email.`,
    });

    // DEV MODE fallback: return the code in the response body only when SMTP is
    // not configured AND we are explicitly in a dev/test environment.
    // This gate uses a strict allowlist (development|test) rather than
    // "not production" so a misconfigured prod instance without NODE_ENV=production
    // never leaks a reset code to the browser.
    if (useDevFallback) {
      return res.json({ ok: true, dev_code: code, dev_notice: "SMTP not configured — code shown here for development/test only" });
    }
  }

  return res.json({ ok: true });
});

// POST /users/set-initial-password — verifies the emailed code and writes a
// real password_hash, completing the legacy-account / reset flow above.
router.post(["/users/set-initial-password", "/users/reset-password"], authLimiter, async (req, res) => {
  const { user_id, email, code, new_password } = req.body as {
    user_id?: number; email?: string; code?: string; new_password?: string;
  };
  if (!email || !code || !new_password) {
    return res.status(400).json({ error: "email, code, and new_password are required" });
  }
  if (new_password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters" });
  }

  // user_id was only ever sent by the old LEGACY_PASSWORD_REQUIRED login
  // flow (login.tsx no longer receives it from /users/login). The general
  // "Forgot password?" flow only has email — fall back to an email-only
  // lookup in that case.
  // Identity is still verified by the random code + expiry check below either way.
  // sql`lower()` for case-insensitive matching throughout — consistent with login()
  const [user] = user_id
    ? await db.select().from(usersTable)
        .where(and(eq(usersTable.id, user_id), sql`lower(${usersTable.email}) = ${email.trim().toLowerCase()}`))
        .limit(1)
    : await db.select().from(usersTable)
        .where(sql`lower(${usersTable.email}) = ${email.trim().toLowerCase()}`)
        .limit(1);
  // All failure paths (no account, wrong code, expired code) use the SAME
  // HTTP status (403) and the SAME generic message — an attacker must not be
  // able to distinguish "no account for this email" from "bad/expired code"
  // via either the status code or the response body.
  const RESET_FAIL = { status: 403, body: { error: "Invalid or expired code. Please request a new one." } } as const;

  if (!user) return res.status(RESET_FAIL.status).json(RESET_FAIL.body);

  if (!user.password_reset_code || !passwordResetCodeMatches(user.password_reset_code, code)) {
    // Per-code attempt cap: after MAX_RESET_CODE_ATTEMPTS wrong guesses
    // the stored code is burned, so a distributed attacker cannot grind
    // the 6-digit space against one emailed code — they must trigger a
    // new email (visible to the account owner) and start over. The
    // counter is the persistent users.password_reset_attempts column,
    // incremented atomically here so concurrent guesses (and API
    // restarts/redeploys) cannot reset or skip the budget.
    if (user.password_reset_code) {
      const [attemptRow] = await db.update(usersTable)
        .set({ password_reset_attempts: sql`${usersTable.password_reset_attempts} + 1` })
        .where(eq(usersTable.id, user.id))
        .returning({ password_reset_attempts: usersTable.password_reset_attempts });
      if (attemptRow && resetCodeAttemptsReached(attemptRow.password_reset_attempts)) {
        await db.update(usersTable)
          .set({ password_reset_code: null, password_reset_expires_at: null, password_reset_attempts: 0 })
          .where(eq(usersTable.id, user.id));
      }
    }
    return res.status(RESET_FAIL.status).json(RESET_FAIL.body);
  }
  if (!user.password_reset_expires_at || user.password_reset_expires_at.getTime() < Date.now()) {
    return res.status(RESET_FAIL.status).json(RESET_FAIL.body);
  }
  // Verified — the guess budget is reset by the updates below, which
  // zero password_reset_attempts on both the consume and burn paths.

  // Standing check before any mutation or token issuance, mirroring login
  // and Google sign-in: this endpoint mints a fresh session token, so
  // without it a suspended/banned (or pending-deletion) account could
  // bypass the login suspension block — and the token_version revocation
  // suspension performs — simply by resetting its password. The verified
  // code is consumed so it cannot be replayed after a later unsuspension;
  // a reinstated user requests a fresh code. Standing is revealed only
  // after the code verified, so anonymous callers learn nothing.
  if (user.is_suspended
      || (user.trust_score !== null && user.trust_score <= -1)
      || user.deletion_status !== "active") {
    await db.update(usersTable)
      .set({ password_reset_code: null, password_reset_expires_at: null, password_reset_attempts: 0 })
      .where(eq(usersTable.id, user.id));
    return res.status(403).json({
      error: "Your account has been suspended. Please contact support@niakofa.com.",
      error_code: "ACCOUNT_SUSPENDED",
    });
  }

  const password_hash = await bcrypt.hash(new_password, 12);
  const [updated] = await db.update(usersTable)
    .set({
      password_hash,
      password_reset_code: null,
      password_reset_expires_at: null,
      password_reset_attempts: 0,
      token_version: sql`${usersTable.token_version} + 1`,
    })
    .where(eq(usersTable.id, user.id))
    .returning();

  disconnectUserSockets(updated.id, "Password changed");
  const token = signTokenById(updated.id, updated.token_version);
  const safeUser = stripSensitiveUserFields(updated);
  return res.json({ user: await sessionUser(safeUser), token });
});

// POST /users/:id/change-password — authenticated password change.
// Requires the current password as proof of possession, distinct from the
// email-code reset flow above (which is for users who've lost access).
router.post("/users/:id/change-password", requireAuth, resolveMeParam, requireOwnership(), authLimiter, async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const { current_password, new_password } = req.body as {
    current_password?: string; new_password?: string;
  };
  if (!current_password || !new_password) {
    return res.status(400).json({ error: "current_password and new_password are required" });
  }
  if (new_password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters" });
  }
  if (new_password === current_password) {
    return res.status(400).json({ error: "New password must be different from current password" });
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
  if (!user) return res.status(404).json({ error: "User not found" });

  if (!user.password_hash) {
    return res.status(403).json({ error_code: "LEGACY_PASSWORD_REQUIRED", user_id: user.id });
  }

  const matches = await bcrypt.compare(current_password, user.password_hash);
  if (!matches) return res.status(401).json({ error: "Current password is incorrect" });

  const password_hash = await bcrypt.hash(new_password, 12);
  const [updatedPw] = await db.update(usersTable)
    .set({
      password_hash,
      token_version: sql`${usersTable.token_version} + 1`,
      updated_at: new Date(),
    })
    .where(eq(usersTable.id, id))
    .returning();

  disconnectUserSockets(updatedPw.id, "Password changed");
  const pwToken = signTokenById(updatedPw.id, updatedPw.token_version);
  const { password_hash: _ph3, is_disposable_test_account: _disposableTestAccount, ...safePwUser } = updatedPw;
  return res.json({ user: await sessionUser(safePwUser), token: pwToken });
});

// GET /users/:id/public — public helper profile, no ownership required.
// Returns only the fields safe for any authenticated user to see.
// helper-profile.tsx calls this to render another helper's profile card.
router.get("/users/:id/public", requireAuth, resolveMeParam, async (req, res) => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
  if (!user) return res.status(404).json({ error: "User not found" });
  // Enforce the "Profile discoverable" privacy toggle: it saved to
  // user_settings but nothing read it, so turning it off changed nothing.
  // A hidden profile reads as not-found to everyone except the owner and
  // admins (same 404 as a missing user, so existence isn't confirmed).
  const callerId = req.authenticatedUserId;
  // Same guard also withholds pending/denied, suspended, and
  // pending-deletion accounts from other users (admins bypass only the
  // discoverability toggle; owner always resolves).
  if (await isProfileLookupHidden({ target: user, callerId })) {
    return res.status(404).json({ error: "User not found" });
  }
  // Blocked pairs (either direction) must not resolve each other's profile
  // by id either — People, requests, Exchange, Stories, and online helpers
  // already hide blocked pairs, but this route still returned name, avatar,
  // city/neighborhood, and helper bio. Same generic 404 as a missing user;
  // the owner always resolves their own profile.
  if (callerId !== undefined && callerId !== id && await isBlockedBetween(callerId, id)) {
    return res.status(404).json({ error: "User not found" });
  }
  // Return only public-safe fields — never email, password, lat/lng, tokens,
  // or any admin/moderation field.
  // With rewards off, scores, counts, and tiers are private to their owner.
  const showScores = isFeatureEnabled("REWARDS") || callerId === id;
  return res.json({
    id: user.id,
    name: user.name,
    avatar_url: user.avatar_url,
    is_helper: user.is_helper,
    neighborhood: user.neighborhood,
    city: user.city,
    trust_score: showScores ? user.trust_score : null,
    help_count: showScores ? user.help_count : undefined,
    no_show_count: showScores ? (user.no_show_count ?? 0) : undefined,
    // Tier + verification
    highest_tier_reached: showScores ? await tierHistoryWithoutLeaderBonus(user.id, user.highest_tier_reached) : null,
    identity_verified: user.identity_verified,
    background_check_status: user.background_check_status,
    helper_languages: user.helper_languages,
    helper_bio: user.helper_bio,
    helper_qualifications: user.helper_qualifications,
    specialties: user.specialties,
    quick_replies: user.quick_replies,
    created_at: user.created_at,
    // Account labels (spec 2027-01-02, slice A): kind line + role badges
    // + earned markers, assembled from the facts that prove them. The
    // is_admin flag is never exposed — staff carry the niakofa_team
    // marker instead.
    account_labels: await getAccountLabels(user.id),
  });
});

// POST /users/:id/scheduled-payments/:spId/pay-from-wallet
// Fulfils a pending scheduled installment using the user's benevolence_wallet
// balance — no card entry needed. Atomically:
//   1. Verifies wallet >= installment amount
//   2. Deducts from benevolence_wallet
//   3. Marks the scheduled_payment as 'paid'
//   4. Increments pledge_paid on the parent request
//   5. Logs a ledger transaction for audit
// Money-moving: debits the stored wallet balance and credits pledge_paid.
// requireApproved like its siblings POST /users/:id/pledge and
// POST /users/:id/scheduled-payment — a pending/denied account (denial flips
// approval_status without suspending) must not move stored balance.
router.post("/users/:id/scheduled-payments/:spId/pay-from-wallet", requireAuth, resolveMeParam, requireApproved, requireOwnership(), async (req, res) => {
  const userId = parseInt(String(req.params.id), 10);
  const spId   = parseInt(String(req.params.spId), 10);
  if (isNaN(userId) || isNaN(spId)) return res.status(400).json({ error: "Invalid id" });

  // Load the scheduled payment
  const [sp] = await db
    .select()
    .from(scheduledPaymentsTable)
    .where(eq(scheduledPaymentsTable.id, spId))
    .limit(1);

  if (!sp) return res.status(404).json({ error: "Scheduled payment not found" });
  if (sp.user_id !== userId) return res.status(403).json({ error: "Forbidden" });
  if (sp.status !== "pending") {
    return res.status(409).json({ error: "This payment has already been fulfilled or cancelled." });
  }
  // Rows stored before amount validation could be negative/fractional-cent;
  // debiting a negative amount would credit the wallet instead.
  if (!(sp.amount > 0) || !isExactCentAmount(sp.amount)) {
    return res.status(409).json({ error: "This scheduled payment has an invalid amount. Cancel it and schedule a new one." });
  }

  // Check wallet balance
  const [user] = await db
    .select({ benevolence_wallet: usersTable.benevolence_wallet })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);

  if (!user) return res.status(404).json({ error: "User not found" });

  const walletBalance = user.benevolence_wallet ?? 0;
  if (walletBalance < sp.amount - 0.001) {
    return res.status(402).json({
      error: `Insufficient wallet balance. You have ${walletBalance.toFixed(2)} but need ${sp.amount.toFixed(2)}.`,
      code: "insufficient_balance",
      wallet_balance: walletBalance,
      required: sp.amount,
    });
  }

  // Cap the installment at the pledge's outstanding balance, same boundary
  // as POST /users/:id/pledge: scheduling never capped the amount, and the
  // balance may have shrunk since (direct pledge), so paying here could
  // inflate pledge_paid past pledge_amount. The UPDATE in the transaction
  // re-checks atomically; this read gives the clean 409 first.
  if (sp.request_id) {
    const [pledge] = await db
      .select({ pledge_amount: requestsTable.pledge_amount, pledge_paid: requestsTable.pledge_paid })
      .from(requestsTable)
      .where(eq(requestsTable.id, sp.request_id))
      .limit(1);
    if (!pledge || !isValidPledgePaymentAmount(sp.amount, pledge.pledge_amount, pledge.pledge_paid)) {
      return res.status(409).json({
        error: "This installment is more than the pledge balance still owed. Cancel it and schedule one for the remaining balance.",
        code: "pledge_balance_exceeded",
      });
    }
  }

  // Atomic transaction: deduct wallet → mark paid → credit pledge_paid
  try {
  await db.transaction(async (tx) => {
    const [debited] = await tx
      .update(usersTable)
      .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} - ${sp.amount}` })
      .where(and(eq(usersTable.id, userId), sql`${usersTable.benevolence_wallet} >= ${sp.amount}`))
      .returning({ id: usersTable.id });
    if (!debited) throw new Error("Wallet balance changed; retry the payment.");

    const [paid] = await tx
      .update(scheduledPaymentsTable)
      .set({ status: "paid" })
      .where(and(eq(scheduledPaymentsTable.id, spId), eq(scheduledPaymentsTable.status, "pending")))
      .returning({ id: scheduledPaymentsTable.id });
    if (!paid) throw new Error("This payment was already processed; retry the read.");

    if (sp.request_id) {
      const [credited] = await tx
        .update(requestsTable)
        .set({ pledge_paid: sql`COALESCE(${requestsTable.pledge_paid}, 0) + ${sp.amount}` })
        .where(and(
          eq(requestsTable.id, sp.request_id),
          // Whole-cent cap, mirroring POST /users/:id/pledge: a concurrent
          // pledge payment must not push pledge_paid past pledge_amount.
          sql`ROUND((COALESCE(${requestsTable.pledge_paid}, 0) + ${sp.amount}) * 100) <= ROUND(${requestsTable.pledge_amount} * 100)`,
        ))
        .returning({ id: requestsTable.id });
      if (!credited) throw new Error("Pledge balance changed; this installment exceeds the balance still owed.");
    }
  });
  } catch (err) {
    // Transaction rolled back (wallet debit included) — surface the
    // race outcomes as 409s instead of an unhandled 500.
    const message = err instanceof Error ? err.message : "";
    if (
      message.startsWith("Wallet balance changed") ||
      message.startsWith("This payment was already processed") ||
      message.startsWith("Pledge balance changed")
    ) {
      return res.status(409).json({ error: message, code: "payment_conflict" });
    }
    throw err;
  }

  // Best-effort audit ledger entry — never blocks the success response
  db.insert(transactionsTable).values({
    user_id: userId,
    request_id: sp.request_id ?? null,
    type: "pledge_repayment",
    amount: sp.amount,
    description: `Installment paid from wallet (sp #${spId}${sp.request_id ? `, req #${sp.request_id}` : ""})`,
  }).catch(err => logger.warn({ err }, "wallet-pay: ledger entry failed"));

  logger.info({ user_id: userId, sp_id: spId, request_id: sp.request_id, amount: sp.amount }, "wallet-pay: installment paid from benevolence_wallet");

  const newBalance = Math.max(0, walletBalance - sp.amount);
  return res.json({
    success: true,
    amount: sp.amount,
    new_wallet_balance: newBalance,
    message: `${sp.amount.toFixed(2)} paid from your Goodwill Fund balance! 💜`,
  });
});

router.get("/users/handle/:username", requireAuth, async (req, res) => {
  const username = normalizeUsername(req.params.username);
  if (!username) return res.status(400).json({ error: "Enter a username with 3 to 20 letters, numbers, or underscores." });
  const [user] = await db.select({
    id: usersTable.id,
    name: usersTable.name,
    username: usersTable.username,
    avatar_url: usersTable.avatar_url,
    city: usersTable.city,
    neighborhood: usersTable.neighborhood,
    approval_status: usersTable.approval_status,
    is_suspended: usersTable.is_suspended,
    deletion_status: usersTable.deletion_status,
  }).from(usersTable).where(sql`lower(${usersTable.username}) = ${username}`).limit(1);
  // A handle must not resolve a hidden, pending/denied, suspended, or
  // pending-deletion account to another user — same generic 404 as an
  // unused username, so existence isn't confirmed. The owner still
  // resolves their own handle (profile-save check in profile.tsx).
  if (!user || await isProfileLookupHidden({ target: user, callerId: req.authenticatedUserId })) {
    return res.status(404).json({ error: "No Niakofa account uses that username." });
  }
  // Same blocked-pair bar as /users/:id/public: a handle must not resolve
  // name/avatar/city/neighborhood across a block (either direction).
  const handleCallerId = req.authenticatedUserId;
  if (handleCallerId !== undefined && handleCallerId !== user.id && await isBlockedBetween(handleCallerId, user.id)) {
    return res.status(404).json({ error: "No Niakofa account uses that username." });
  }
  const { approval_status: _approval, is_suspended: _suspended, deletion_status: _deletion, ...publicUser } = user;
  return res.json(publicUser);
});

router.get("/users/:id", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const parsed = GetUserParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!parsed.success) return res.status(400).json({ error: "Invalid id" });
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, parsed.data.id)).limit(1);
  if (!user) return res.status(404).json({ error: "User not found" });
  const safeUser = stripSensitiveUserFields(user);
  return res.json(await sessionUser(safeUser));
});

router.patch("/users/:id", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const pParsed = UpdateUserParams.safeParse({ id: parseInt(String(req.params.id)) });
  const bParsed = UpdateUserBody.safeParse(req.body);
  if (!pParsed.success || !bParsed.success) return res.status(400).json({ error: "Invalid request" });
  const { name, avatar_url, neighborhood, is_helper, city, specialties, phone_masked, quick_replies, username } = bParsed.data;

  // BUG-5-H02: Build the update object from an explicit allowlist of safe
  // fields only. Never allow is_admin, role, trust_score, token_version, or
  // any other privileged column to be set via this user-facing endpoint, even
  // if they somehow appear in the Zod-parsed body (the `as any` cast below
  // was a potential vector for privilege escalation if the schema drifted).
  const updates: Partial<typeof usersTable.$inferInsert> = {};
  if (name !== undefined) updates.name = name;
  if (avatar_url !== undefined) updates.avatar_url = avatar_url;
  if (neighborhood !== undefined) updates.neighborhood = neighborhood;
  if (is_helper !== undefined) updates.is_helper = is_helper;

  // Extended profile fields — validated by UpdateUserBody Zod schema above,
  // read from bParsed.data so they go through the single schema-validation point.
  if (city !== undefined) updates.city = city;
  if (specialties !== undefined) updates.specialties = specialties;
  if (phone_masked !== undefined) updates.phone_masked = phone_masked;
  if (quick_replies !== undefined) updates.quick_replies = quick_replies;
  if (username !== undefined) {
    const handle = normalizeUsername(username);
    if (!handle) return res.status(400).json({ error: "Enter a username with 3 to 20 letters, numbers, or underscores." });
    const [taken] = await db.select({ id: usersTable.id }).from(usersTable).where(sql`lower(${usersTable.username}) = ${handle}`).limit(1);
    if (taken && taken.id !== pParsed.data.id) return res.status(409).json({ error: "That username belongs to another Niakofa account." });
    updates.username = handle;
  }

  if (Object.keys(updates).length === 0) return res.status(400).json({ error: "No fields to update" });
  const [user] = await db.update(usersTable).set(updates).where(eq(usersTable.id, pParsed.data.id)).returning();
  if (!user) return res.status(404).json({ error: "User not found" });
  const safeUser = stripSensitiveUserFields(user);
  return res.json(safeUser);
});

router.patch("/users/:id/location", requireAuth, resolveMeParam, requireOwnership(), gpsLimiter, async (req, res) => {
  const pParsed = UpdateUserLocationParams.safeParse({ id: parseInt(req.params.id as string) });
  const bParsed = UpdateUserLocationBody.safeParse(req.body);
  if (!pParsed.success || !bParsed.success) return res.status(400).json({ error: "Invalid request" });
  const { lat, lng, heading, speed } = bParsed.data;
  // location_updated_at is stamped in this same write as lat/lng so freshness
  // can never be read between the position landing and its timestamp landing.
  // (Previously a separate post-response middleware wrote this column, which
  // meant a second round trip and a window where a presence read could see a
  // fresh position with a stale/missing location_updated_at.)
  let [user] = await db.update(usersTable)
    .set({ lat, lng, heading: heading ?? null, speed: speed ?? null, location_updated_at: new Date() })
    .where(eq(usersTable.id, pParsed.data.id))
    .returning();
  if (!user) return res.status(404).json({ error: "User not found" });

  // L1: derive the stored city from the same fix (geocode is cached from
  // the community lookup below). A resolved city replaces a missing or
  // stale one; an unresolvable fix leaves the existing city untouched.
  const derivedCity = await deriveCityFromCoords(lat, lng);
  const cityUpdate = derivedCity && derivedCity !== user.city ? { city: derivedCity } : {};

  // Only a VERIFIED county resolution moves a user. This is what moves a
  // member from one county pool to another when they travel: a fix that
  // resolves to a community replaces the previous assignment. A valid
  // no-match (resolved, but no US jurisdiction) does NOT clear the
  // assignment — a member briefly pinging from outside a covered area
  // (or from a place the geocoder cannot place in a county) must not lose
  // their pool/county assignment; only a verified county change moves them.
  try {
    const resolvedCommunityId = await resolveCommunityFromFreshLocation({
      currentCommunityId: user.community_id ?? null,
      lat,
      lng,
    }, { createIfMissing: canAutoCreateCommunityFromLocation(user) });
    if (resolvedCommunityId != null) {
      [user] = await db.update(usersTable)
        .set({ community_id: resolvedCommunityId, updated_at: new Date(), ...cityUpdate })
        .where(eq(usersTable.id, user.id))
        .returning();
    } else {
      // L2 residual: null-on-ping = keep-existing. Apply only the derived
      // city (if any); the assignment write is deliberately absent here.
      [user] = await db.update(usersTable)
        .set({ updated_at: new Date(), ...cityUpdate })
        .where(eq(usersTable.id, user.id))
        .returning();
    }
  } catch (err) {
    // L2: a geocoding FAILURE is not a resolved fix. reverseGeocode throws
    // ReverseGeocodeUnavailableError precisely so a transient Mapbox outage
    // (or a missing token) is distinguishable from a valid no-match —
    // clearing community_id here would strip a member's pool/county
    // assignment on every provider blip. Keep the existing assignment and
    // retry resolution on the next ping; only the derived city (if any)
    // is applied.
    logger.warn(
      { err, user_id: user.id },
      "location community geocoding unavailable — keeping existing assignment",
    );
    [user] = await db.update(usersTable)
      .set({ updated_at: new Date(), ...cityUpdate })
      .where(eq(usersTable.id, user.id))
      .returning();
  }

  if (user.helper_mode_active) {
    // Exact position goes ONLY to requesters of currently matched requests
    // (claimed/en_route/arrived). Never broadcast: every authenticated
    // socket — including unapproved accounts — would receive it. The
    // general map uses fuzzed, opt-in GET /helpers/online.
    const matched = await db
      .select({
        id: requestsTable.id,
        requester_id: requestsTable.requester_id,
        helper_id: requestsTable.helper_id,
        status: requestsTable.status,
        requester_approval_status: usersTable.approval_status,
        requester_is_suspended: usersTable.is_suspended,
        requester_deletion_status: usersTable.deletion_status,
      })
      .from(requestsTable)
      .innerJoin(usersTable, eq(usersTable.id, requestsTable.requester_id))
      .where(and(
        eq(requestsTable.helper_id, user.id),
        inArray(requestsTable.status, [...TRACKING_ACTIVE_STATUSES]),
      ));
    let targets = exactLocationTargets(user, matched);
    // A pair matched before either side blocked the other must not keep
    // receiving the helper's exact position: either-direction blocked
    // requesters are barred, and a lookup failure fails closed (no exact
    // location to anyone) rather than risking delivery to a blocked pair.
    try {
      const blockedRequesterIds = await blockedUserIdsAgainst(
        targets.map((target) => target.requester_id),
        [user.id],
      );
      targets = targets.filter((target) => !blockedRequesterIds.has(target.requester_id));
    } catch (err) {
      logger.warn(
        { err, user_id: user.id },
        "blocked-pair lookup unavailable — withholding exact helper location",
      );
      targets = [];
    }
    for (const target of targets) {
      await sendToUsers([target.requester_id], {
        type: "helper_location",
        payload: {
          request_id: target.request_id,
          id: user.id,
          lat: user.lat,
          lng: user.lng,
          heading: user.heading,
        },
      });
    }
  }
  const { password_hash: _ph, is_disposable_test_account: _disposableTestAccount, ...safeUser } = user;
  return res.json(safeUser);
});

router.patch("/users/:id/helper-mode", requireAuth, resolveMeParam, requireApproved, requireOwnership(), async (req, res) => {
  const pParsed = UpdateHelperModeParams.safeParse({ id: parseInt(String(req.params.id)) });
  const bParsed = UpdateHelperModeBody.safeParse(req.body);
  if (!pParsed.success || !bParsed.success) return res.status(400).json({ error: "Invalid request" });

  // The Settings/Profile screens already hide the "Go Online" toggle from
  // anyone who isn't an approved helper, but that's a client-side
  // convenience, not enforcement — without this check, a direct API call
  // could flip helper_mode_active on for an unapproved account, and every
  // other system (push targeting, the map's online-helpers query,
  // auto-assign) trusts that flag alone with no second check of
  // helper_status. This is the actual enforcement boundary.
  if (bParsed.data.active) {
    const [existing] = await db.select({ helper_status: usersTable.helper_status, is_suspended: usersTable.is_suspended })
      .from(usersTable).where(eq(usersTable.id, pParsed.data.id)).limit(1);
    if (existing?.helper_status !== "approved") {
      return res.status(403).json({ error: "Only approved helpers can go online. Apply to become a helper in your profile first." });
    }
    // A suspended account keeps its `helper_status: "approved"` row (suspension is
    // reversible and separate from re-review), so the approved check above alone
    // isn't sufficient — without this, a suspended helper could still flip
    // themselves back online via a direct API call.
    if (existing.is_suspended) {
      return res.status(403).json({ error: "Your helper account is suspended. Contact support for more information." });
    }
  }

  const [user] = await db.update(usersTable)
    .set({ helper_mode_active: bParsed.data.active })
    .where(eq(usersTable.id, pParsed.data.id))
    .returning();
  if (!user) return res.status(404).json({ error: "User not found" });
  // Id only — no name/coordinates to the whole hub. Maps refresh the
  // fuzzed opt-in helper list via GET /helpers/online.
  broadcast({
    type: bParsed.data.active ? "helper_online" : "helper_offline",
    payload: { id: user.id },
  });
  const { password_hash: _ph, is_disposable_test_account: _disposableTestAccount, ...safeUser } = user;
  return res.json(safeUser);
});

router.post("/users/:id/pledge", requireAuth, requireApproved, requireOwnership(), async (req, res) => {
  const pParsed = MakePledgePaymentParams.safeParse({ id: parseInt(String(req.params.id)) });
  const bParsed = MakePledgePaymentBody.safeParse(req.body);
  if (!pParsed.success || !bParsed.success) return res.status(400).json({ error: "Invalid request" });
  const { request_id, amount } = bParsed.data;
  const [request] = await db.select(requestSelect).from(requestsTable)
    .where(and(eq(requestsTable.id, request_id), eq(requestsTable.requester_id, pParsed.data.id)))
    .limit(1);
  if (!request) return res.status(404).json({ error: "Request not found or unauthorized" });

  // The generated body schema only requires amount >= 0.01: a sub-cent amount
  // drifted pledge_paid/ledger by residue, and an amount above the
  // outstanding balance inflated pledge_paid past pledge_amount. The wallet
  // UI caps at outstanding; enforce it here too (the UPDATE below re-checks
  // atomically so concurrent pledges cannot both pass this read).
  if (!isExactCentAmount(amount)) {
    return res.status(400).json({ error: "amount must be a whole number of cents" });
  }
  if (!isValidPledgePaymentAmount(amount, request.pledge_amount, request.pledge_paid)) {
    return res.status(409).json({ error: "This pledge has no outstanding balance covering that amount." });
  }

  // Dedup check: prevent double-submission from the same user on the same request
  // within a 10-second window (e.g. accidental double-tap). Must include user_id so
  // that User A's pledge doesn't block User B pledging the same amount on the same
  // request — a cross-user denial-of-service that a missing user_id filter would cause.
  const [recentDup] = await db.select({ id: transactionsTable.id })
    .from(transactionsTable)
    .where(and(
      eq(transactionsTable.user_id, pParsed.data.id),
      eq(transactionsTable.request_id, request_id),
      eq(transactionsTable.type, "pledge_sent"),
      eq(transactionsTable.amount, -amount),
      sql`${transactionsTable.created_at} > NOW() - INTERVAL '10 seconds'`,
    ))
    .limit(1);
  if (recentDup) return res.status(409).json({ error: "Duplicate pledge — please wait a moment before pledging again." });

  // Atomic increment — never read-then-write pledge_paid; two concurrent pledges
  // on the same request reading the same original value and writing back would
  // make the second write silently overwrite the first. COALESCE handles NULL.
  const [updated] = await db.update(requestsTable)
    .set({ pledge_paid: sql`COALESCE(${requestsTable.pledge_paid}, 0) + ${amount}` })
    .where(and(
      eq(requestsTable.id, request_id),
      // Whole-cent comparison: never let pledge_paid pass pledge_amount,
      // even when two pledges race past the outstanding check above.
      sql`ROUND((COALESCE(${requestsTable.pledge_paid}, 0) + ${amount}) * 100) <= ROUND(${requestsTable.pledge_amount} * 100)`,
    ))
    .returning();
  if (!updated) {
    return res.status(409).json({ error: "This pledge has no outstanding balance covering that amount." });
  }

  // BUG-C07/C08: Do NOT credit benevolence_wallet or insert pledge_received here.
  // The Stripe webhook (payment_intent.succeeded) is the sole authoritative path
  // for crediting the helper's wallet. Doing it here causes double-credit when
  // the webhook fires for the same payment.
  await db.insert(transactionsTable).values({
    user_id: pParsed.data.id,
    request_id: request_id,
    type: "pledge_sent",
    amount: -amount,
    description: request.title,
  });

  // Record payment_transactions row so this pledge appears in the financial ledger.
  // state = "pending_contribution" — a real Stripe charge may have already been confirmed
  // by the frontend (PaymentIntent flow) or will be fulfilled on the honor system.
  await db.insert(paymentTransactionsTable).values({
    request_id: request_id,
    helper_id: request.helper_id ?? null,
    requester_id: pParsed.data.id,
    amount,
    state: "pending_contribution",
    payment_type: "pay_it_forward",
    notes: "Pay It Forward pledge",
  });

  broadcast({ type: "request_updated", payload: { ...updated, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null } });
  // Full notice only to the payer; the broadcast is a sanitized refresh
  // trigger (no amount, identity, or request title to every socket).
  void sendToUsers([pParsed.data.id], { type: "pledge_paid", payload: { user_id: pParsed.data.id, request_id, amount, request_title: request.title } });
  broadcast({ type: "pledge_paid", payload: { request_id } });
  // Participant serializer, not the raw row: the requester keeps their own
  // pledge fields but not the Stripe travel-auth intent id, operation keys,
  // moderation reason, or geog (same boundary as lifecycle responses).
  return res.json({ ...toParticipantRequest({ ...updated }, "requester"), requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null });
});

// GET /users/:id/transactions — real activity history with pagination
// Supports ?limit (1-100, default 50) and ?offset (default 0) for "Load more".
router.get("/users/:id/transactions", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const rawLimit  = parseInt(String(req.query.limit  ?? "50"));
  const rawOffset = parseInt(String(req.query.offset ?? "0"));
  const limit  = Math.min(Math.max(1,  isNaN(rawLimit)  ? 50 : rawLimit),  100);
  const offset = Math.max(0, isNaN(rawOffset) ? 0 : rawOffset);

  const [txns, countRows] = await Promise.all([
    db.select().from(transactionsTable)
      .where(eq(transactionsTable.user_id, id))
      .orderBy(sql`${transactionsTable.created_at} DESC`)
      .limit(limit)
      .offset(offset),
    db.select({ count: sql<number>`COUNT(*)::int` })
      .from(transactionsTable)
      .where(eq(transactionsTable.user_id, id)),
  ]);
  const total = (countRows[0]?.count ?? 0) as number;
  const hasMore = offset + txns.length < total;

  // Backward-compatible: always return array at root so the generated client still works.
  // Pagination metadata available as headers for callers that need it.
  res.setHeader("X-Total-Count", String(total));
  res.setHeader("X-Has-More", String(hasMore));
  return res.json(txns);
});

// POST /users/:id/scheduled-payment — save a future repayment intent
router.post("/users/:id/scheduled-payment", requireAuth, requireApproved, requireOwnership(), async (req, res) => {
  const pParsed = CreateScheduledPaymentParams.safeParse({ id: parseInt(String(req.params.id)) });
  const bParsed = CreateScheduledPaymentBody.safeParse(req.body);
  if (!pParsed.success || !bParsed.success) return res.status(400).json({ error: "Invalid request" });
  const { request_id, amount, scheduled_date, note } = bParsed.data;
  // Generated schema checks types only: a negative amount stored here would
  // later credit the wallet in pay-from-wallet, and a fractional-cent amount
  // would debit sub-cent residue. Bound it like other money inputs.
  if (!(amount > 0) || amount > 10000 || !isExactCentAmount(amount)) {
    return res.status(400).json({ error: "amount must be a positive exact-cent amount up to $10,000" });
  }
  if (Number.isNaN(new Date(scheduled_date).getTime())) {
    return res.status(400).json({ error: "scheduled_date must be a valid date" });
  }
  const userId = pParsed.data.id;
  const [user] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user) return res.status(404).json({ error: "User not found" });
  // BUG-H07: Verify the requester owns the request they're scheduling a payment for
  const [requestRow] = await db.select({ requester_id: requestsTable.requester_id })
    .from(requestsTable).where(eq(requestsTable.id, request_id)).limit(1);
  if (!requestRow) return res.status(404).json({ error: "Request not found" });
  if (requestRow.requester_id !== userId) return res.status(403).json({ error: "You can only schedule payments for your own requests" });
  const [scheduled] = await db.insert(scheduledPaymentsTable).values({
    user_id: userId,
    request_id,
    amount,
    scheduled_date: new Date(scheduled_date),
    status: "pending",
    note: note ?? null,
  }).returning();
  // Full notice only to the scheduler; broadcast is a sanitized trigger.
  void sendToUsers([userId], {
    type: "pledge_scheduled",
    payload: { user_id: userId, request_id, amount, scheduled_date },
  });
  broadcast({ type: "pledge_scheduled", payload: { request_id } });
  return res.status(201).json({ ...scheduled, scheduled_date: scheduled.scheduled_date.toISOString() });
});

// GET /users/:id/scheduled-payment — list future payment intents
router.get("/users/:id/scheduled-payment", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const parsed = GetScheduledPaymentsParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!parsed.success) return res.status(400).json({ error: "Invalid id" });
  const rows = await db.select().from(scheduledPaymentsTable)
    .where(eq(scheduledPaymentsTable.user_id, parsed.data.id))
    .orderBy(scheduledPaymentsTable.scheduled_date);
  return res.json(rows.map((r: (typeof rows)[number]) => ({ ...r, scheduled_date: r.scheduled_date.toISOString() })));
});

// DELETE /users/:id/scheduled-payment/:paymentId — cancel a scheduled payment
router.delete("/users/:id/scheduled-payment/:paymentId", requireAuth, requireOwnership(), async (req, res) => {
  const userId = parseInt(String(req.params.id));
  const paymentId = parseInt(String(req.params.paymentId));
  if (isNaN(userId) || isNaN(paymentId)) return res.status(400).json({ error: "Invalid id" });
  const [deleted] = await db.delete(scheduledPaymentsTable)
    .where(and(
      eq(scheduledPaymentsTable.id, paymentId),
      eq(scheduledPaymentsTable.user_id, userId)
    ))
    .returning();
  if (!deleted) return res.status(404).json({ error: "Scheduled payment not found or does not belong to this user" });
  return res.json({ ok: true, deleted_id: paymentId });
});

// GET /users/:id/outstanding-pledges — requests with unpaid pledge balance
router.get("/users/:id/outstanding-pledges", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const requests = await db.select(requestSelect).from(requestsTable)
    .where(
      and(
        eq(requestsTable.requester_id, id),
        eq(requestsTable.payment_type, "pay_it_forward"),
        eq(requestsTable.status, "completed"),
      )
    );
  const outstanding = requests.filter((r: (typeof requests)[number]) => (r.pledge_amount ?? 0) > (r.pledge_paid ?? 0));
  return res.json(outstanding.map((r: (typeof outstanding)[number]) => ({
    ...r,
    requester_name: null,
    requester_avatar: null,
    helper_name: null,
    distance_miles: null,
    estimated_duration_min: null,
  })));
});

// POST /users/:id/avatar — update profile photo (base64 data URL)
router.post("/users/:id/avatar", requireAuth, resolveMeParam, requireApproved, requireOwnership(), async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const { dataUrl } = req.body as { dataUrl?: string };
  if (!dataUrl || !dataUrl.startsWith("data:image/")) {
    return res.status(400).json({ error: "Invalid image data — must be a base64 data URL starting with data:image/" });
  }
  // Enforce reasonable size limit (~5 MB base64)
  if (dataUrl.length > 7 * 1024 * 1024) {
    return res.status(413).json({ error: "Image too large — max 5 MB" });
  }
  const [user] = await db
    .update(usersTable)
    .set({ avatar_url: dataUrl, updated_at: new Date() })
    .where(eq(usersTable.id, id))
    .returning();
  if (!user) return res.status(404).json({ error: "User not found" });
  const { password_hash: _ph, is_disposable_test_account: _disposableTestAccount, ...safeUser } = user;
  return res.json(safeUser);
});

// GET /users/:id/settings — fetch user notification + privacy prefs (upserts defaults if first visit)
router.get("/users/:id/settings", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const [existing] = await db.select().from(userSettingsTable).where(eq(userSettingsTable.user_id, id)).limit(1);
  if (existing) {
    // Specialties live in two places: user_settings.specialties (JSON string,
    // written by Profile -> Helper Settings) and users.specialties (array,
    // read by matching + public profile). If settings was never set, surface
    // the user record's list so the dialog doesn't show an empty selection
    // for a helper who already has specialties. An explicit "[]" (cleared)
    // is respected and not backfilled.
    if (existing.specialties == null) {
      const [user] = await db.select({ specialties: usersTable.specialties })
        .from(usersTable).where(eq(usersTable.id, id)).limit(1);
      if (user?.specialties?.length) {
        return res.json({ ...existing, specialties: JSON.stringify(user.specialties) });
      }
    }
    return res.json(existing);
  }
  // First visit — create defaults
  const [created] = await db.insert(userSettingsTable).values({ user_id: id }).returning();
  return res.status(201).json(created);
});

// PUT /users/:id/settings — persist notification + privacy prefs
router.put("/users/:id/settings", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const expectedUpdatedAt = typeof req.body?.expected_updated_at === "string"
    ? new Date(req.body.expected_updated_at)
    : undefined;
  if (expectedUpdatedAt && Number.isNaN(expectedUpdatedAt.getTime())) {
    return res.status(400).json({ error: "Invalid expected_updated_at" });
  }
  const currentRows = await db.select().from(userSettingsTable)
    .where(eq(userSettingsTable.user_id, id)).limit(1);
  if (expectedUpdatedAt && currentRows[0] &&
      currentRows[0].updated_at.getTime() !== expectedUpdatedAt.getTime()) {
    return res.status(409).json({
      error: "Settings changed elsewhere. Reload before saving.",
      settings: currentRows[0],
    });
  }
  const allowed = [
    "notif_nearby_requests", "notif_emergency", "notif_task_accepted",
    "notif_wallet_updates", "notif_community_activity", "notif_pledge_reminders",
    "notif_exchange_activity", "notif_exchange_digest", "notif_optional_paused",
    "notif_exchange_needs", "notif_exchange_offers", "notif_exchange_goods",
    "notif_exchange_services", "notif_exchange_urgent_aid",
    "exchange_digest_area", "exchange_digest_timezone",
    "privacy_profile_visible", "privacy_live_location", "privacy_activity_sharing",
    "privacy_anonymous_giving", "service_radius_miles", "max_travel_miles", "specialties",
    "preferred_language", "spirit_animal", "location_marker_style",
  ];
  const updates: Record<string, unknown> = { updated_at: new Date() };
  for (const key of allowed) {
    if (req.body[key] === undefined) continue;
    if ((key.startsWith("notif_") || key.startsWith("privacy_")) && typeof req.body[key] !== "boolean") {
      return res.status(400).json({ error: `${key} must be a boolean` });
    }
    if (key === "service_radius_miles" && !isValidMiles(req.body[key], SERVICE_RADIUS_MILES)) {
      return res.status(400).json({ error: `service_radius_miles must be between ${SERVICE_RADIUS_MILES.min} and ${SERVICE_RADIUS_MILES.max}` });
    }
    if (key === "max_travel_miles" && !isValidMiles(req.body[key], MAX_TRAVEL_MILES)) {
      return res.status(400).json({ error: `max_travel_miles must be between ${MAX_TRAVEL_MILES.min} and ${MAX_TRAVEL_MILES.max}` });
    }
    if (key === "exchange_digest_area" &&
        (typeof req.body[key] !== "string" || req.body[key].trim().length < 2 || req.body[key].trim().length > 80)) {
      return res.status(400).json({ error: "exchange_digest_area must be a coarse area label" });
    }
    if (key === "exchange_digest_timezone" && !isIanaTimeZone(req.body[key])) {
      return res.status(400).json({ error: "exchange_digest_timezone must be an IANA timezone" });
    }
    if (key === "specialties") {
      // Stored as a JSON string in user_settings; must be an array of strings.
      let parsed: unknown;
      try { parsed = typeof req.body[key] === "string" ? JSON.parse(req.body[key]) : req.body[key]; }
      catch { return res.status(400).json({ error: "specialties must be a JSON array of strings" }); }
      if (!Array.isArray(parsed) || parsed.some((s) => typeof s !== "string" || s.length > 64) || parsed.length > 32) {
        return res.status(400).json({ error: "specialties must be a JSON array of strings" });
      }
      updates[key] = JSON.stringify(parsed);
      continue;
    }
    // Invalid enum choices must fail loudly like the other settings
    // fields: silently dropping them returned 200 with the old value, so
    // the client toasted success for a choice that never persisted.
    if (key === "preferred_language" && !isValidPreferredLanguage(req.body[key])) {
      return res.status(400).json({ error: "preferred_language is not a supported language" });
    }
    if (key === "spirit_animal" && !isValidSpiritAnimal(req.body[key])) {
      return res.status(400).json({ error: "spirit_animal is not a supported companion" });
    }
    if (key === "location_marker_style" && !isValidLocationMarkerStyle(req.body[key])) {
      return res.status(400).json({ error: "location_marker_style must be puck or spirit" });
    }
    updates[key] = req.body[key];
  }
  // Atomic upsert on the user_id unique constraint. The previous
  // select-then-insert-or-update was a race: two concurrent first-saves for
  // the same brand-new user (e.g. a double-submit, or the settings page and
  // onboarding both writing defaults) could both see "no existing row" and
  // both attempt an insert — one throws a unique-constraint error, which the
  // user experiences as "my settings didn't save" even though the other
  // write actually landed. ON CONFLICT DO UPDATE makes this a single atomic
  // statement with no such window.
  const [row] = await db.insert(userSettingsTable)
    .values({ user_id: id, ...updates })
    .onConflictDoUpdate({ target: userSettingsTable.user_id, set: updates })
    .returning();
  // Keep users.specialties (read by matching + public profile) in sync with
  // the Helper Settings selection; previously the settings copy was written
  // and never read anywhere, so chosen specialties had no effect.
  if (typeof updates.specialties === "string") {
    await db.update(usersTable)
      .set({ specialties: JSON.parse(updates.specialties) as string[], updated_at: new Date() })
      .where(eq(usersTable.id, id));
  }
  return res.json(row);
});


// Note: panic contacts are managed via PATCH /verification/panic-contacts/:userId
// (the route the frontend actually calls — see verification.ts). A duplicate
// PATCH /users/:id/panic-contacts route previously lived here with zero
// frontend callers and zero test coverage; removed rather than left as dead
// code that could silently drift from the real one.

// Community assignment follows the member's verified location — it is NOT
// a free self-service picker. The community determines which Community Pool
// backs a member's requests, so accepting an arbitrary client-supplied id
// (or a null clear) would let any account move itself into any county's
// pool and defeat the location-derived assignment (registration + GPS ping).
// The request-new flow calls this after geocoding its pin; the server now
// re-resolves the community from the member's OWN stored coordinates and
// applies the assignment only when the request matches that resolution.
router.put("/users/me/community", requireAuth, async (req, res) => {
  const userId = req.authenticatedUserId as number;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const { community_id } = req.body as { community_id?: number | null };
  if (community_id !== null && community_id !== undefined && (typeof community_id !== "number" || !Number.isInteger(community_id) || community_id <= 0)) {
    return res.status(400).json({ error: "community_id must be a positive integer" });
  }
  if (community_id == null) {
    return res.status(400).json({ error: "community_id cannot be cleared; your community follows your verified location" });
  }

  const [user] = await db
    .select({ id: usersTable.id, lat: usersTable.lat, lng: usersTable.lng, community_id: usersTable.community_id, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, deletion_status: usersTable.deletion_status })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!user) return res.status(404).json({ error: "User not found" });

  const hasStoredLocation = user.lat != null && user.lng != null;
  let resolvedCommunityId: number | null = null;
  if (hasStoredLocation) {
    try {
      resolvedCommunityId = await resolveCommunityFromFreshLocation({
        currentCommunityId: user.community_id ?? null,
        lat: user.lat,
        lng: user.lng,
      }, { createIfMissing: canAutoCreateCommunityFromLocation(user) });
    } catch (err) {
      // Geocoding unavailable: fail closed and keep the existing assignment,
      // exactly like the location ping (L2).
      logger.warn({ err, user_id: userId }, "community assignment geocoding unavailable — keeping existing assignment");
      return res.status(503).json({ error: "Community could not be verified from your location right now" });
    }
  }

  const decision = decideVerifiedCommunityAssignment({
    requestedCommunityId: community_id,
    resolvedCommunityId,
    hasStoredLocation,
  });
  if (!decision.ok) {
    return res.status(403).json({ error: "community_id does not match your verified location" });
  }

  const [updated] = await db
    .update(usersTable)
    .set({ community_id: resolvedCommunityId, updated_at: new Date() })
    .where(eq(usersTable.id, userId))
    .returning({ id: usersTable.id, community_id: usersTable.community_id });

  if (!updated) return res.status(404).json({ error: "User not found" });
  return res.json({ ok: true, community_id: updated.community_id });
});

// Account deletion is an anonymization workflow, not a cascade-delete. Active
// requests still need a live requester/helper relationship until they are
// completed or cancelled, so both self-service and admin deletion use the same
// guard. Completed history is retained against the anonymized account.
const ACTIVE_REQUESTER_STATUSES = ["open", "claimed", "en_route", "arrived", "pending_owner_approval", "pending_payment"] as const;
const ACTIVE_HELPER_STATUSES = ["claimed", "en_route", "arrived"] as const;
const ACCOUNT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

async function findBlockingActiveRequests(userId: number) {
  return db
    .select({ id: requestsTable.id, status: requestsTable.status })
    .from(requestsTable)
    .where(
      or(
        and(eq(requestsTable.requester_id, userId), inArray(requestsTable.status, ACTIVE_REQUESTER_STATUSES)),
        and(eq(requestsTable.helper_id, userId), inArray(requestsTable.status, ACTIVE_HELPER_STATUSES)),
      ),
    )
    .limit(5);
}

// diaspora_hub_pledges.pledged_by is now ON DELETE SET NULL (migration 0069),
// so a pledge record can no longer be destroyed by deleting the pledging
// user's account. This app-level block stays as defense in depth: unlike
// requests, there's no "cancel it first" self-service path for a pledge, and
// blocking here keeps a financial audit trail tied to a resolvable user
// rather than silently going anonymous mid-flow. We block on ANY pledge the
// user ever made rather than trying to guess which states are safe.
async function findBlockingPledges(userId: number) {
  return db
    .select({ id: diasporaHubPledgesTable.id, status: diasporaHubPledgesTable.status })
    .from(diasporaHubPledgesTable)
    .where(eq(diasporaHubPledgesTable.pledged_by, userId))
    .limit(5);
}

type AccountDeletionResult = {
  deletionScheduledAt: Date;
  alreadyPending: boolean;
};

function deletionError(code: string, message: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

async function anonymizeAccount(userId: number): Promise<AccountDeletionResult> {
  const blocking = await findBlockingActiveRequests(userId);
  if (blocking.length > 0) {
    throw deletionError(
      "ACCOUNT_DELETION_BLOCKED",
      "This account has an active help request. Complete or cancel live requests before deleting the account.",
      { blocking_request_ids: blocking.map((request) => request.id) },
    );
  }

  const blockingPledges = await findBlockingPledges(userId);
  if (blockingPledges.length > 0) {
    throw deletionError(
      "ACCOUNT_DELETION_BLOCKED",
      "This account has hub pledge history that must remain attached to a resolvable account. Resolve or export the pledge before deleting the account.",
      { blocking_pledge_ids: blockingPledges.map((pledge) => pledge.id) },
    );
  }

  const now = new Date();
  const deletionScheduledAt = new Date(now.getTime() + ACCOUNT_RETENTION_MS);
  let updated = false;
  let effectiveScheduledAt = deletionScheduledAt;

  // Conditional status transition makes retries safe: only the first request
  // moves an active account into pending_purge and starts storage cleanup.
  await db.transaction(async (tx) => {
    const blockingExchange = await prepareExchangeAccountDeletion(tx, userId, now);
    if (blockingExchange.length) {
      throw deletionError(
        "ACCOUNT_DELETION_BLOCKED",
        "Complete or cancel live Exchange coordination before deleting the account.",
        { blocking_pickup_request_ids: blockingExchange },
      );
    }
    await tx.delete(pushSubscriptionsTable).where(eq(pushSubscriptionsTable.user_id, userId));
    // Keep the owning Sparks and all MediaAsset rows until strict object
    // deletion succeeds. The hourly media cleanup worker retries tombstones;
    // deleting rows here would lose the only durable object-key ledger.
    await tx.update(exchangeSparksTable).set({
      status: "deletion_pending",
      updated_at: now,
    }).where(eq(exchangeSparksTable.author_user_id, userId));
    await tx.update(mediaAssetsTable).set({
      status: "deleted",
      metadata: sql`jsonb_set(jsonb_set(${mediaAssetsTable.metadata}, '{storage_cleanup_pending}', 'true'::jsonb, true), '{account_cleanup_pending}', 'true'::jsonb, true)`,
      updated_at: now,
    }).where(eq(mediaAssetsTable.owner_user_id, userId));
    // Nia memory and conversation text are personal data, not community or
    // financial history. Erase both in the same privacy transition.
    await tx.delete(niaConversationsTable).where(eq(niaConversationsTable.user_id, userId));
    await tx.delete(niaMemoriesTable).where(eq(niaMemoriesTable.user_id, userId));
    await tx.update(scheduledPaymentsTable)
      .set({ status: "cancelled" })
      .where(and(eq(scheduledPaymentsTable.user_id, userId), eq(scheduledPaymentsTable.status, "pending")));
    await tx.delete(helperAvailabilityTable).where(eq(helperAvailabilityTable.user_id, userId));
    await tx.delete(userSettingsTable).where(eq(userSettingsTable.user_id, userId));

    const [changed] = await tx.update(usersTable)
      .set({
        name: "Deleted account",
        email: `deleted-user-${userId}@deleted.niakofa.invalid`,
        avatar_url: null,
        lat: null,
        lng: null,
        heading: null,
        speed: null,
        location_updated_at: null,
        neighborhood: null,
        city: null,
        phone_masked: null,
        panic_contacts: null,
        password_hash: null,
        password_reset_code: null,
        password_reset_expires_at: null,
        password_reset_attempts: 0,
        google_id: null,
        oauth_provider: null,
        is_helper: false,
        helper_mode_active: false,
        helper_status: "offline",
        helper_languages: null,
        helper_qualifications: null,
        helper_bio: null,
        helper_vehicle: null,
        helper_social_links: null,
        helper_skills: null,
        specialties: null,
        quick_replies: null,
        organization_name: null,
        organization_description: null,
        account_type: "individual",
        is_suspended: true,
        suspended_at: now,
        suspended_reason: "Account deletion requested",
        approval_status: "denied",
        token_version: sql`${usersTable.token_version} + 1`,
        deletion_status: "pending_purge",
        deletion_requested_at: now,
        deletion_scheduled_at: deletionScheduledAt,
        updated_at: now,
      })
      .where(and(eq(usersTable.id, userId), eq(usersTable.deletion_status, "active")))
      .returning({ id: usersTable.id, deletion_scheduled_at: usersTable.deletion_scheduled_at });

    if (changed) {
      updated = true;
      effectiveScheduledAt = changed.deletion_scheduled_at ?? deletionScheduledAt;
      return;
    }

    const [existing] = await tx
      .select({
        id: usersTable.id,
        deletion_status: usersTable.deletion_status,
        deletion_scheduled_at: usersTable.deletion_scheduled_at,
      })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    if (!existing) throw deletionError("USER_NOT_FOUND", "User not found");
    effectiveScheduledAt = existing.deletion_scheduled_at ?? deletionScheduledAt;
  });

  return { deletionScheduledAt: effectiveScheduledAt, alreadyPending: !updated };
}

function sendDeletionAccepted(res: Response, result: AccountDeletionResult, requestedByAdmin: boolean) {
  return res.status(202).json({
    ok: true,
    status: "pending_purge",
    deletion_scheduled_at: result.deletionScheduledAt.toISOString(),
    message: requestedByAdmin
      ? "The account has been removed from active use. Required community and financial records will be retained as anonymous history and purged within 30 days."
      : "Your personal account data has been removed from active use. Required community and financial records will be retained as anonymous history and the account will be purged within 30 days.",
  });
}

function sendDeletionError(res: Response, error: unknown, logMessage: string) {
  const typed = error as {
    code?: string;
    message?: string;
    blocking_request_ids?: number[];
    blocking_pledge_ids?: number[];
    blocking_pickup_request_ids?: number[];
  };
  if (typed.code === "ACCOUNT_DELETION_BLOCKED") {
    return res.status(409).json({
      error: typed.message,
      ...(typed.blocking_request_ids ? { blocking_request_ids: typed.blocking_request_ids } : {}),
      ...(typed.blocking_pledge_ids ? { blocking_pledge_ids: typed.blocking_pledge_ids } : {}),
      ...(typed.blocking_pickup_request_ids ? { blocking_pickup_request_ids: typed.blocking_pickup_request_ids } : {}),
    });
  }
  if (typed.code === "USER_NOT_FOUND") return res.status(404).json({ error: "User not found" });
  logger.error({ err: error }, logMessage);
  return res.status(500).json({ error: "Failed to delete account" });
}

// Self-delete: authenticated user requests account deletion. Personal data is
// anonymized immediately, tokens are revoked in the same transaction, and
// historical community/financial rows remain available for their required
// retention period. Uses the token subject as the canonical source — never a
// path parameter.
router.delete("/users/me", requireAuth, async (req, res) => {
  const userId = req.authenticatedUserId as number;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  try {
    return sendDeletionAccepted(res, await anonymizeAccount(userId), false);
  } catch (error) {
    return sendDeletionError(res, error, "self-delete: failed");
  }
});

// BUG-H03: Account deletion is admin-only. requireOwnership() would let any
// authenticated user delete any other account by crafting the path parameter.
router.delete("/users/:id", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const userId = parseInt(String(req.params.id));
  if (isNaN(userId)) return res.status(400).json({ error: "Invalid id" });

  try {
    return sendDeletionAccepted(res, await anonymizeAccount(userId), true);
  } catch (error) {
    return sendDeletionError(res, error, "admin-delete: failed");
  }
});

router.patch("/users/:id/moderation", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const userId = parseInt(String(req.params.id));
  if (isNaN(userId)) return res.status(400).json({ error: "Invalid id" });
  const { action } = req.body as { action: "warn" | "ban" | "suspend" };
  if (!["warn", "ban", "suspend"].includes(action)) return res.status(400).json({ error: "Invalid action" });

  if (action === "ban") {
    // Set trust_score to -1 as banned flag + hard suspension
    await db.update(usersTable)
      .set({ trust_score: -1, helper_mode_active: false, is_suspended: true, suspended_at: new Date(), suspended_reason: "Banned by admin", token_version: sql`${usersTable.token_version} + 1` })
      .where(eq(usersTable.id, userId));
    // The DB flip alone doesn't remove this user from maps already open on
    // other clients — GET /helpers/online re-filters on next poll/refetch,
    // but connected clients hold onto markers in local state indefinitely
    // (see map.tsx helper_online/helper_offline handlers). Broadcast the
    // same event the manual "go offline" toggle sends so every open map
    // drops the marker immediately.
    broadcast({ type: "helper_offline", payload: { id: userId } });
    disconnectUserSockets(userId, "Account suspended");
  } else if (action === "suspend") {
    // Soft suspension
    await db.update(usersTable)
      .set({ is_suspended: true, suspended_at: new Date(), suspended_reason: req.body.reason ?? "Suspended by admin", helper_mode_active: false, token_version: sql`${usersTable.token_version} + 1` })
      .where(eq(usersTable.id, userId));
    broadcast({ type: "helper_offline", payload: { id: userId } });
    disconnectUserSockets(userId, "Account suspended");
  } else {
    // Reduce trust score by 10 for a warning
    await db.update(usersTable)
      .set({ trust_score: sql`GREATEST(0, ${usersTable.trust_score} - 10)` })
      .where(eq(usersTable.id, userId));
  }
  return res.json({ ok: true, action, user_id: userId });
});

// PUT /users/:id/availability
router.put("/users/:id/availability", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const userId = parseInt(req.params.id as string);
  if (isNaN(userId)) return res.status(400).json({ error: "Invalid id" });
  const { windows, timezone } = req.body as { windows: Array<{ day_of_week: number; start_min: number; end_min: number }>; timezone?: string };
  if (!Array.isArray(windows)) return res.status(400).json({ error: "windows must be an array" });
  // Windows are wall-clock times in the helper's own timezone; without
  // storing it, matching evaluated them on the UTC server clock and every
  // window was shifted by the helper's UTC offset. The browser timezone is
  // kept in user_settings.availability_timezone, separate from the Exchange
  // digest's own timezone.
  if (timezone !== undefined && !isIanaTimeZone(timezone)) {
    return res.status(400).json({ error: "timezone must be an IANA timezone" });
  }
  for (const w of windows) {
    if (w.day_of_week < 0 || w.day_of_week > 6) return res.status(400).json({ error: "day_of_week must be 0-6" });
    if (w.start_min < 0 || w.start_min > 1439) return res.status(400).json({ error: "start_min must be 0-1439" });
    if (w.end_min < 1 || w.end_min > 1440) return res.status(400).json({ error: "end_min must be 1-1440" });
    if (w.start_min >= w.end_min) return res.status(400).json({ error: "start_min must be less than end_min" });
  }
  if (timezone !== undefined) {
    await db.insert(userSettingsTable)
      .values({ user_id: userId, availability_timezone: timezone })
      .onConflictDoUpdate({ target: userSettingsTable.user_id, set: { availability_timezone: timezone, updated_at: new Date() } });
  }
  await db.delete(helperAvailabilityTable).where(eq(helperAvailabilityTable.user_id, userId));
  if (windows.length > 0) {
    await db.insert(helperAvailabilityTable).values(
      windows.map(w => ({ user_id: userId, day_of_week: w.day_of_week, start_min: w.start_min, end_min: w.end_min }))
    );
  }
  return res.json({ ok: true, count: windows.length });
});

// GET /users/:id/availability
router.get("/users/:id/availability", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const userId = parseInt(req.params.id as string);
  if (isNaN(userId)) return res.status(400).json({ error: "Invalid id" });
  const windows = await db
    .select()
    .from(helperAvailabilityTable)
    .where(eq(helperAvailabilityTable.user_id, userId))
    .orderBy(helperAvailabilityTable.day_of_week, helperAvailabilityTable.start_min);
  return res.json(windows);
});

// POST /users/:id/logout — revoke every token issued before this request by
// advancing the account token version. The next request made with an older
// token is rejected by requireAuth/requireApproved.
router.post("/users/:id/logout", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const userId = parseInt(String(req.params.id));
  if (isNaN(userId)) return res.status(400).json({ error: "Invalid id" });
  await db.update(usersTable)
    .set({ token_version: sql`${usersTable.token_version} + 1` })
    .where(eq(usersTable.id, userId));
  disconnectUserSockets(userId, "Logged out");
  return res.json({ ok: true });
});

// GET all users (admin)
// Returns approval_status and account_type so admins can see pending/denied
// accounts and distinguish individual vs. organization vs. business accounts
// from the user list without needing separate fetches.
//
// Supports server-side search (?q=) and pagination (?limit=&offset=).
// Always returns { users, total, limit, offset } — never a raw array —
// so the admin UI can display "Showing X of Y" accurately even when total
// users exceed the page limit. Previously returned a raw array capped at 200,
// causing the admin Users tab count to silently plateau and show wrong numbers.
router.get("/users", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const limitParam  = parseInt(String(req.query.limit  ?? "200"), 10);
  const offsetParam = parseInt(String(req.query.offset ?? "0"),   10);
  const limit  = Number.isFinite(limitParam)  ? Math.min(Math.max(limitParam,  1), 500) : 200;
  const offset = Number.isFinite(offsetParam) && offsetParam > 0 ? offsetParam : 0;

  // Case-insensitive full-table search so an admin can find any user regardless
  // of insertion order — previously the list was hard-capped at the first 200 rows
  // with no way to reach anyone past that cutoff, and search happened only client-side.
  // A purely-numeric query also matches the user's ID directly, so admin tools
  // (e.g. the community reassignment form) can resolve a raw ID to a name/email
  // for confirmation before performing a destructive action.
  const qAsId = /^\d+$/.test(q) ? parseInt(q, 10) : null;
  const whereClause = q
    ? (qAsId !== null
        ? sql`(${usersTable.id} = ${qAsId} OR lower(${usersTable.name}) LIKE ${"%" + q.toLowerCase() + "%"} OR lower(${usersTable.email}) LIKE ${"%" + q.toLowerCase() + "%"})`
        : sql`(lower(${usersTable.name}) LIKE ${"%" + q.toLowerCase() + "%"} OR lower(${usersTable.email}) LIKE ${"%" + q.toLowerCase() + "%"})`)
    : undefined;

  const baseQuery = db.select({
    id: usersTable.id,
    name: usersTable.name,
    email: usersTable.email,
    is_helper: usersTable.is_helper,
    helper_status: usersTable.helper_status,
    helper_skills: usersTable.helper_skills,
    trust_score: usersTable.trust_score,
    help_count: usersTable.help_count,
    is_suspended: usersTable.is_suspended,
    suspended_at: usersTable.suspended_at,
    suspended_reason: usersTable.suspended_reason,
    created_at: usersTable.created_at,
    approval_status: usersTable.approval_status,
    diaspora_hub_id: usersTable.diaspora_hub_id,
    account_type: usersTable.account_type,
    is_admin: usersTable.is_admin,
    // Background check fields — used by BackgroundCheckAdmin in the admin UI
    background_check_status: usersTable.background_check_status,
    background_check_completed_at: usersTable.background_check_completed_at,
  }).from(usersTable);

  const [users, [{ total }]] = await Promise.all([
    (whereClause ? baseQuery.where(whereClause) : baseQuery)
      .orderBy(usersTable.id)
      .limit(limit)
      .offset(offset),
    whereClause
      ? db.select({ total: sql<number>`COUNT(*)::int` }).from(usersTable).where(whereClause)
      : db.select({ total: sql<number>`COUNT(*)::int` }).from(usersTable),
  ]);

  // Return both the page of users AND the true total so the admin UI can
  // show "Showing X of Y" instead of silently implying the list is complete.
  return res.json({ users, total, limit, offset });
});

// PATCH /users/:id/helper-application
// Two modes:
//   1. User submitting their own application (sends helper_skills, helper_bio, etc.) — requireOwnership
//   2. Admin reviewing an application (sends status: approved|denied|rejected) — requireAdmin
//      "rejected" is accepted as an alias for "denied" since the admin UI's bulk-action
//      buttons send "rejected" while the single-review flow sends "denied" — both are
//      normalized to the same stored value.
router.patch("/users/:id/helper-application", requireAuth, async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid user id" });

  const {
    status,
    helper_skills,
    helper_languages,
    helper_qualifications,
    helper_bio,
    helper_vehicle,
    helper_social_links,
  } = req.body as {
    status?: string;
    helper_skills?: string[];
    helper_languages?: string[];
    helper_qualifications?: string[];
    helper_bio?: string;
    helper_vehicle?: string;
    helper_social_links?: string[];
  };

  const authenticatedUserId = req.authenticatedUserId;
  if (!authenticatedUserId) return res.status(401).json({ error: "Authentication required" });

  // Admin status review path
  if (status !== undefined) {
    const [admin] = await db.select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status }).from(usersTable).where(eq(usersTable.id, authenticatedUserId)).limit(1);
    if (!isActiveApprovedAdmin(admin)) return res.status(403).json({ error: "Forbidden: Admin access required" });

    const normalizedStatus = status === "rejected" ? "denied" : status;
    if (!["pending", "approved", "denied"].includes(normalizedStatus)) {
      return res.status(400).json({ error: "status must be pending | approved | denied" });
    }

    const [updated] = await db
      .update(usersTable)
      .set({
        helper_status: normalizedStatus,
        is_helper: normalizedStatus === "approved",
        // Denying (or reverting to pending) a previously-approved helper must
        // also force them offline — GET /helpers/online now filters on
        // helper_status='approved' too, but a stale helper_mode_active:true
        // row would still let them appear as "online" the moment an admin
        // re-approves them later without the helper re-toggling anything.
        ...(normalizedStatus !== "approved" ? { helper_mode_active: false } : {}),
        updated_at: new Date(),
      })
      .where(eq(usersTable.id, id))
      .returning();

    if (!updated) return res.status(404).json({ error: "User not found" });
    if (normalizedStatus !== "approved") {
      // Immediately drop this helper's marker from every open map — see the
      // matching comment on PATCH /users/:id/moderation.
      broadcast({ type: "helper_offline", payload: { id } });
    }
    const safe = stripSensitiveUserFields(updated);
    return res.json(safe);
  }

  // User submitting their own helper application
  if (authenticatedUserId !== id) return res.status(403).json({ error: "Forbidden: You can only update your own application" });

  const [applicant] = await db
    .select({ is_suspended: usersTable.is_suspended, approval_status: usersTable.approval_status })
    .from(usersTable)
    .where(eq(usersTable.id, authenticatedUserId))
    .limit(1);
  if (applicant?.is_suspended) {
    return res.status(403).json({ error: "Account suspended — contact support" });
  }
  if (applicant?.approval_status !== "approved") {
    return res.status(403).json({ error: "Account pending approval", approval_status: applicant?.approval_status ?? "pending" });
  }

  if (!helper_skills || helper_skills.length === 0) {
    return res.status(400).json({ error: "At least one skill is required" });
  }

  // Signup sends social links as one free-text string while the column is
  // text[]; normalize both shapes so a filled-in social field can't fail
  // the whole application insert. Qualifications are trust claims, so
  // only the known signup vocabulary is stored.
  const normalizedQualifications =
    helper_qualifications === undefined
      ? []
      : normalizeHelperQualifications(helper_qualifications);
  if (!normalizedQualifications) {
    return res.status(400).json({ error: "Invalid qualifications" });
  }
  const normalizedSocialLinks = normalizeHelperSocialLinks(helper_social_links);
  if (helper_social_links !== undefined && normalizedSocialLinks === undefined) {
    return res.status(400).json({ error: "Invalid social links" });
  }

  const [updated] = await db
    .update(usersTable)
    .set({
      helper_skills,
      helper_languages: helper_languages ?? [],
      helper_qualifications: normalizedQualifications,
      helper_bio: helper_bio ?? null,
      helper_vehicle: helper_vehicle ?? null,
      helper_social_links: normalizedSocialLinks ?? null,
      helper_status: "pending",
      updated_at: new Date(),
    })
    .where(eq(usersTable.id, id))
    .returning();

  if (!updated) return res.status(404).json({ error: "User not found" });
  const safe = stripSensitiveUserFields(updated);

  // Notify admin in real time that a new helper application needs review.
  // (The register-time is_helper=true path also broadcasts this, but most
  // users submit their full application through this PATCH after registration.)
  broadcast({
    type: "new_helper_application",
    payload: {
      user_id: updated.id,
      name: updated.name,
      helper_skills: updated.helper_skills,
      created_at: new Date().toISOString(),
    },
  });

  return res.json(safe);
});

// PUT /users/:id/helper-skills — an existing helper updates their own
// skills after onboarding. Deliberately separate from PATCH
// helper-application: re-submitting an application resets helper_status
// to "pending", which would demote an approved helper (and wipe their
// bio/languages) for a simple skills change. This preserves status,
// is_helper, bio, and every other application field.
router.put("/users/:id/helper-skills", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid user id" });

  const helper_skills = normalizeHelperSkills((req.body as { helper_skills?: unknown })?.helper_skills);
  if (!helper_skills) {
    return res.status(400).json({ error: "Choose at least one skill (up to 30)." });
  }

  const [existing] = await db
    .select({ helper_status: usersTable.helper_status, is_suspended: usersTable.is_suspended })
    .from(usersTable)
    .where(eq(usersTable.id, id))
    .limit(1);
  if (!existing) return res.status(404).json({ error: "User not found" });
  if (existing.is_suspended) {
    return res.status(403).json({ error: "Account suspended — contact support" });
  }
  if (existing.helper_status !== "approved" && existing.helper_status !== "pending") {
    return res.status(403).json({ error: "Submit a helper application before updating skills." });
  }

  const [updated] = await db
    .update(usersTable)
    .set({ helper_skills, updated_at: new Date() })
    .where(eq(usersTable.id, id))
    .returning({ helper_skills: usersTable.helper_skills, helper_status: usersTable.helper_status });
  if (!updated) return res.status(404).json({ error: "User not found" });
  return res.json(updated);
});

// PUT /users/:id/helper-profile — an existing helper updates their own
// bio/languages/vehicle after onboarding. Same rationale as helper-skills
// above: PATCH helper-application resets helper_status to "pending" (and
// onboarding re-submit wipes languages/vehicle), so a profile tweak must
// not demote an approved helper. This preserves status and all else.
router.put("/users/:id/helper-profile", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid user id" });

  const profile = normalizeHelperProfile(req.body);
  if (!profile) {
    return res.status(400).json({
      error: "Bio must be 500 characters or fewer, with up to 16 languages, a valid transportation option, known qualifications, and valid social links.",
    });
  }

  const [existing] = await db
    .select({ helper_status: usersTable.helper_status, is_suspended: usersTable.is_suspended })
    .from(usersTable)
    .where(eq(usersTable.id, id))
    .limit(1);
  if (!existing) return res.status(404).json({ error: "User not found" });
  if (existing.is_suspended) {
    return res.status(403).json({ error: "Account suspended — contact support" });
  }
  if (existing.helper_status !== "approved" && existing.helper_status !== "pending") {
    return res.status(403).json({ error: "Submit a helper application before updating your helper profile." });
  }

  const [updated] = await db
    .update(usersTable)
    .set({ ...profile, updated_at: new Date() })
    .where(eq(usersTable.id, id))
    .returning({
      helper_bio: usersTable.helper_bio,
      helper_languages: usersTable.helper_languages,
      helper_vehicle: usersTable.helper_vehicle,
      helper_qualifications: usersTable.helper_qualifications,
      helper_social_links: usersTable.helper_social_links,
      helper_status: usersTable.helper_status,
    });
  if (!updated) return res.status(404).json({ error: "User not found" });
  return res.json(updated);
});

// GET /users/:id/sponsor-history — contribution and payment history for a user.
// Owners only (requireOwnership). Returns up to 50 most recent payment transactions,
// joined with the request title/category so the UI can render meaningful rows.
router.get("/users/:id/sponsor-history", requireAuth, resolveMeParam, requireOwnership(), async (req, res) => {
  const userId = parseInt(String(req.params.id), 10);
  if (isNaN(userId)) return res.status(400).json({ error: "Invalid id" });

  const history = await db
    .select({
      id: paymentTransactionsTable.id,
      request_id: paymentTransactionsTable.request_id,
      amount: paymentTransactionsTable.amount,
      state: paymentTransactionsTable.state,
      payment_type: paymentTransactionsTable.payment_type,
      sponsored_by: paymentTransactionsTable.sponsored_by,
      notes: paymentTransactionsTable.notes,
      created_at: paymentTransactionsTable.created_at,
      request_title: requestsTable.title,
      request_category: requestsTable.category,
    })
    .from(paymentTransactionsTable)
    .leftJoin(requestsTable, eq(requestsTable.id, paymentTransactionsTable.request_id))
    .where(eq(paymentTransactionsTable.requester_id, userId))
    .orderBy(sql`${paymentTransactionsTable.created_at} DESC`)
    .limit(50);

  return res.json(history);
});

// ── POST /users/me/accept-tos — record liability/community ToS acceptance ─────
// Called by the WaiverModal after the user scrolls through and checks all boxes.
// Stores the version string so future ToS updates can require re-acceptance.
// Only the current version may be recorded (see lib/tos-waiver): a stale
// client must not overwrite a current acceptance with an old version, and
// arbitrary client-supplied strings are not an acceptance record. The
// frontend keeps the waiver modal open for retry when this fails.
router.post("/users/me/accept-tos", requireAuth, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const acceptance = validateTosAcceptance(req.body);
  if (!acceptance.ok) {
    return res.status(400).json({
      error: acceptance.error,
      requires_tos_waiver: true,
      current_version: CURRENT_TOS_VERSION,
    });
  }
  const { version } = acceptance;

  await db
    .update(usersTable)
    .set({
      tos_waiver_accepted_at: new Date(),
      tos_waiver_version: version,
    })
    .where(eq(usersTable.id, userId));

  return res.json({ ok: true, accepted_at: new Date().toISOString(), version });
});

// PATCH /users/:id/toggle-admin — grant or revoke is_admin flag (admin only)
// Cannot self-demote to prevent lockout (returns 409).
router.patch("/users/:id/toggle-admin", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const targetId = parseInt(String(req.params.id));
  const callerId = req.authenticatedUserId!;
  if (isNaN(targetId)) return res.status(400).json({ error: "Invalid id" });
  if (targetId === callerId) return res.status(409).json({ error: "Cannot modify your own admin status" });

  const [target] = await db.select({ is_admin: usersTable.is_admin }).from(usersTable).where(eq(usersTable.id, targetId)).limit(1);
  if (!target) return res.status(404).json({ error: "User not found" });

  const newValue = !target.is_admin;
  await db.update(usersTable).set({ is_admin: newValue }).where(eq(usersTable.id, targetId));

  logger.info({ caller: callerId, target: targetId, granted: newValue }, "admin: is_admin toggled");
  return res.json({ ok: true, user_id: targetId, is_admin: newValue });
});

export default router;
