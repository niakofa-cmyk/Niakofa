/**
 * Niakofa Rate Limiting Middleware
 *
 * Philosophy from the product doc: protect good people, never punish them.
 * All error messages are SOFT — informative, not hostile.
 * Limits escalate from gentle warnings to hard stops only when necessary.
 *
 * Trust model (future): high-trust/verified users get higher limits.
 * Today: IP-based and userId-based limits that are generous but enforceable.
 */
import type { NextFunction, Request, Response } from "express";
import { makeLimiter, skipLocalhostInDev, userOrIpKey } from "../lib/rateLimitStore";

export { skipLocalhostInDev };

/**
 * In development mode, skip rate limiting for loopback requests (127.0.0.1,
 * ::1, ::ffff:127.0.0.1). This prevents the dev test cycle — where a
 * developer may call the login endpoint many times in a few minutes — from
 * triggering the 10/15-min auth cap and locking out their own console.
 *
 * Production (NODE_ENV !== "development") always enforces limits regardless
 * of IP, so this never affects live deployments.
 */
// ── 1. Auth Routes (10 / 15 min) ─────────────────────────────────────────────
// Protects: login, signup, password reset against brute-force / credential stuffing.
export const authLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  prefix: "auth",
  failClosed: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  message: {
    error:
      "Too many sign-in attempts from this device. Please wait 15 minutes and try again. " +
      "If you're having trouble, contact support@niakofa.com.",
  },
});

// ── 2. Request Creation (10 / hour per requester) ────────────────────────────
// Protects against spam help requests, troll floods, fake emergencies.
// Keyed by requester_id from body (not IP) — prevents VPN bypass while
// allowing multiple users behind a shared NAT.
export const requestCreationLimiter = makeLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  prefix: "request-create",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    // Key on the authenticated userId set by parseAuth (runs before all routes).
    // Never key on req.body.requester_id — unauthenticated body data can be spoofed
    // to rotate around the limit.
    const userId = req.authenticatedUserId;
    return userId ? `req-create-${userId}` : `req-create-ip-${req.ip ?? "unknown"}`;
  },
  message: {
    error:
      "You've created several requests recently. " +
      "Please wait a few minutes before creating another — this keeps the map clear for people who need help most.",
  },
});

// ── Request claims (10 / 15 min per helper) ──────────────────────────────────
// Claims change request ownership and may lead to a payout. Require the shared
// production counter so concurrent API workers cannot each apply a local limit.
export const requestClaimLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  prefix: "request-claim",
  failClosed: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  message: {
    error: "You've claimed several requests recently. Please pause before claiming another.",
  },
});

// ── 3. GPS Location Updates (1 / 3 seconds per user) ─────────────────────────
// Prevents battery drain, server overload, and GPS stream abuse.
// Keyed by userId from URL params so one user can't block another.
export const gpsLimiter = makeLimiter({
  windowMs: 3_000,
  limit: 1,
  prefix: "gps",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) =>
    `gps-${req.params?.["id"] ?? "unknown"}-${req.ip ?? ""}`,
  message: {
    error:
      "Location updates are throttled to protect the network. " +
      "Your app will automatically retry — no action needed.",
  },
});

// ── 4. Payment Endpoints (20 / 15 min) ───────────────────────────────────────
// Protects: payout triggers, payment-intent creation, wallet operations
// against replay attacks and spam triggers.
// Keyed by userId when authenticated (avoids punishing other users on shared
// networks like offices or CGNAT; unauthenticated payment attempts fall back
// to IP which is fine since they'll fail auth anyway).
export const paymentLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  prefix: "payment",
  failClosed: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const userId = req.authenticatedUserId;
    return userId ? `payment-${userId}` : `payment-ip-${req.ip ?? "unknown"}`;
  },
  message: {
    error:
      "Too many payment requests in a short period. " +
      "Please wait a few minutes before trying again.",
  },
});

// ── 5. General API compatibility export ──────────────────────────────────────
// The real global limiter is apiTrafficLimiter in rate-limit.hardened.ts and is
// mounted once in app.ts after parseAuth. This remains a no-op because it is
// still present in many route definitions; aliasing it to the real limiter
// would reintroduce the old global-plus-route double-count bug.
export const generalApiLimiter = (
  _req: Request,
  _res: Response,
  next: NextFunction,
) => next();

// Upload-session creation is bounded separately from chunk writes so normal
// resumable transfers and retries are not interrupted after they begin.
export const MEDIA_UPLOAD_WINDOW_MS = 60 * 60 * 1000;
export const MEDIA_UPLOAD_LIMIT = 30;

export function createMediaUploadLimiter(overrides: {
  windowMs?: number;
  limit?: number;
  prefix?: string;
  skip?: (req: Request) => boolean | Promise<boolean>;
} = {}) {
  const prefix = overrides.prefix ?? "media-upload";
  return makeLimiter({
    windowMs: overrides.windowMs ?? MEDIA_UPLOAD_WINDOW_MS,
    limit: overrides.limit ?? MEDIA_UPLOAD_LIMIT,
    prefix,
    failClosed: true,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: overrides.skip ?? skipLocalhostInDev,
    keyGenerator: (req) => userOrIpKey(req, prefix),
    message: {
      error: "You've started several uploads recently. Please wait before trying again.",
    },
  });
}

export const mediaUploadLimiter = createMediaUploadLimiter();

// ── 6. Chat Messages (30 / min per user) ─────────────────────────────────────
// Key on the authenticated userId (set by parseAuth before this runs).
// Falls back to IP only when there is no verified token (should not happen
// on POST chat since requireAuth runs first, but defensive).
// ── 5b. Community Posts (5 / 15 min per user) ────────────────────────────────
// Gratitude/community feed posts. Keyed by authenticated userId (route now
// requires requireAuth — see Incident in CLAUDE.md). This limiter was
// referenced in artifacts/nia-service/REPLIT_GODFATHER.md's changelog as
// already added, but never actually existed in this file — added for real.
export const communityPostLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  prefix: "community-post",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `community-post-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "You're posting a little fast — take a short break and try again." },
});

// ── 5b2. Community Deletes (30 / 15 min per user) ─────────────────────────
// Deleting your own Moment/media must not share the 5/15 posting budget:
// a creator who just posted several Moments still needs to remove one.
// Separate prefix/counter, generous but bounded against scripted deletion.
export const communityDeleteLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  prefix: "community-delete",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `community-delete-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "Too many deletions in a short period. Please wait a few minutes and try again." },
});

// ── 5c. Community Likes (60 / 15 min per user) ───────────────────────────────
// Likes are cheap and now idempotent per-user (gratitude_likes unique index),
// but still throttled against scripted spam-liking.
export const communityLikeLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  prefix: "community-like",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `community-like-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "Too many likes too fast — slow down a little." },
});

export const chatLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 30,
  prefix: "chat",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `chat-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "You're sending messages too fast. Slow down a little." },
});
// ── 7. Crisis-Aware Chat (20 / min per user, tighter during crisis window) ───
// Used by nia-proxy for the /nia/chat endpoint. Named "crisis-aware" because
// we intentionally keep this generous — someone in a mental health moment
// should not hit a rate limit. 20/min is still abuse protection without
// punishing someone who needs to talk.
export const crisisAwareChatLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 20,
  prefix: "nia-chat",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `nia-chat-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "You're sending messages too quickly. Please slow down." },
});

// ── 8. Nia Chat History (60 / 15 min per user) ───────────────────────────────
// History reads are cheap but should still be throttled against scraping.
export const niaChatHistoryLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  prefix: "nia-history",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `nia-history-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "Too many history requests. Please wait a moment." },
});

// ── 9. Admin Endpoints (300 / 15 min) ────────────────────────────────────────
// Admin 2.0 polls multiple endpoints (boundary imports, neighborhoods, stats,
// pending-summary, pool, Nia status). A 30/15m cap causes 429s that empty the
// GIS UI and hide Verify Geometry. Keep abuse protection, allow normal ops.
// Keyed by userId when authenticated — two admins on the same office network
// should not share a rate-limit bucket.
export const adminLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  prefix: "admin",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const userId = req.authenticatedUserId;
    return userId ? `admin-${userId}` : `admin-ip-${req.ip ?? "unknown"}`;
  },
  message: { error: "Too many admin requests. Please slow down." },
});

// ── 10. Voice I/O (30 / hour per user) ───────────────────────────────────────
// STT and TTS calls hit OpenAI — cost-sensitive. 30/hour is generous for
// real usage but protects against accidental loops or abuse.
export const voiceLimiter = makeLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  prefix: "voice",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `voice-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "Voice limit reached. Please wait an hour before trying again." },
});

// ── 11. Navigation / Directions (60 / min per user) ──────────────────────────
// Mapbox directions calls are metered — 60/min is generous for real turn-by-turn
// usage (a new route request per second) while blocking runaway loops or scrapers.
export const navigationLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  prefix: "nav",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  keyGenerator: (req) => {
    const r = req as typeof req & { authenticatedUserId?: number };
    return `nav-${r.authenticatedUserId ?? req.ip ?? "unknown"}`;
  },
  message: { error: "Too many route requests. Please wait a moment before fetching a new route." },
});

// Internal job-triggered Nia check-ins are bounded and require the shared
// production counter; the user-facing safety check-in endpoint remains separate.
export const niaCheckinLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 30,
  prefix: "nia-checkin",
  failClosed: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipLocalhostInDev,
  message: { error: "Nia check-in requests are temporarily limited. Try again shortly." },
});
