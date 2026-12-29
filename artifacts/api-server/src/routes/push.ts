import { Router } from "express";
import webpush from "web-push";
import { db, pushSubscriptionsTable, requestsTable, usersTable, userSettingsTable } from "@workspace/db";
import { eq, and, sql, inArray } from "drizzle-orm";
import { sendAlertEmail } from "../lib/mailer";
import { logger } from "../lib/logger";
import type { NotificationType } from "../lib/notification-types";
import { requireAuth } from "../middlewares/auth";
import { requireOwnership } from "../middlewares/authz";
import { isApprovedWsActor } from "../lib/ws-actor-standing";
import { blockedUserIdsAgainst } from "../lib/user-blocks";

const router = Router();

const VAPID_PUBLIC = process.env["VAPID_PUBLIC_KEY"] ?? "";
const VAPID_PRIVATE = process.env["VAPID_PRIVATE_KEY"] ?? "";

if (VAPID_PUBLIC && VAPID_PRIVATE) {
  try {
    webpush.setVapidDetails(
      "mailto:hello@payitforward.community",
      VAPID_PUBLIC,
      VAPID_PRIVATE
    );
    logger.info("web-push: VAPID keys loaded successfully");
  } catch (err) {
    // Invalid VAPID key — log and degrade gracefully. Push notifications will
    // be disabled but the server continues running. Fix by regenerating VAPID
    // keys with: npx web-push generate-vapid-keys and updating Railway vars.
    logger.error({ err }, "web-push: invalid VAPID keys — push notifications disabled. " +
      "Regenerate with: npx web-push generate-vapid-keys");
  }
}

router.get("/push/vapid-public-key", (_req, res) => {
  res.json({ publicKey: VAPID_PUBLIC });
});

router.post("/push/subscribe", requireAuth, requireOwnership("userId"), async (req, res) => {
  const { userId, subscription } = req.body as { userId: number; subscription: webpush.PushSubscription };
  if (!userId || !subscription?.endpoint) return res.status(400).json({ error: "userId and subscription required" });

  await db
    .insert(pushSubscriptionsTable)
    .values({
      user_id: userId,
      endpoint: subscription.endpoint,
      subscription: subscription as unknown as Record<string, unknown>,
    })
    .onConflictDoUpdate({
      target: pushSubscriptionsTable.endpoint,
      set: {
        user_id: userId,
        subscription: subscription as unknown as Record<string, unknown>,
        updated_at: new Date(),
      },
    });

  return res.json({ ok: true });
});

router.post("/push/unsubscribe", requireAuth, requireOwnership("userId"), async (req, res) => {
  const { userId, endpoint } = req.body as { userId: number; endpoint?: string };
  if (!userId) return res.status(400).json({ error: "userId required" });
  if (typeof endpoint !== "string" || endpoint.length === 0) {
    return res.status(400).json({ error: "endpoint required" });
  }
  await db
    .delete(pushSubscriptionsTable)
    .where(and(eq(pushSubscriptionsTable.user_id, userId), eq(pushSubscriptionsTable.endpoint, endpoint)));
  return res.json({ ok: true });
});

export type PushPayload = {
  title: string;
  body: string;
  urgency?: string;
  requestId?: number;
  // Same-origin path the notification opens on click (service worker
  // rejects anything that is not a root-relative path).
  url?: string;
  icon?: string;
  // notifType drives user-settings gate:
  //   "nearby_requests"    → notif_nearby_requests
  //   "task_accepted"      → notif_task_accepted
  //   "wallet"             → notif_wallet_updates
  //   "pledge_reminders"   → notif_pledge_reminders
  //   "community"          → notif_community_activity
  //   "exchange"           → notif_exchange_activity
  //   "exchange_digest"    → notif_exchange_digest
  //   "emergency"          → notif_emergency (emergencies always bypass gate)
  //   "nia_checkin" → not gated (always send)
  //   "admin_alerts" → operational alerts to admins, not gated
  //   "messages" → direct/hub messages + incoming calls, not gated
  //     (no settings toggle exists; like task coordination, a member
  //     must be reachable when the app is closed)
  // Required so an omitted classification cannot bypass notification preferences.
  notifType: NotificationType;
  // Optional Exchange discovery dimensions. These are ignored for essential
  // pickup coordination, which uses task_accepted and bypasses these filters.
  exchangeListingType?: "need" | "offer";
  exchangeResourceType?: "goods" | "services";
  exchangeUrgentAid?: boolean;
};

export type PushDeliveryStatus = "delivered" | "email_fallback" | "no_subscriptions" | "disabled" | "failed" | "skipped";

export type PushDeliveryResult = {
  status: PushDeliveryStatus;
  attemptedSubscriptions: number;
  deliveredSubscriptions: number;
  fallbackEmailSent: boolean;
};

/**
 * Radius + payload for alerting nearby helpers that a request just went
 * live. Emergency/high requests alert 15 miles and emergencies use the
 * always-on "emergency" class; everything else is a 5-mile opt-in
 * "nearby_requests" alert. Every go-live path (creation, payment-hold
 * release, rematch) must use this so an urgent request never downgrades
 * to a gated local alert just because payment confirmed after posting.
 */
export function nearbyRequestAlert(request: {
  urgency: string;
  title: string;
  id: number;
}): { radiusMiles: number; payload: PushPayload } {
  const urgent = request.urgency === "emergency" || request.urgency === "high";
  return {
    radiusMiles: urgent ? 15 : 5,
    payload: {
      title:
        request.urgency === "emergency"
          ? "🚨 EMERGENCY — Help Needed Now!"
          : urgent
            ? "🔴 Urgent Request Nearby"
            : "💙 Help Request Near You",
      body: request.title,
      urgency: request.urgency,
      requestId: request.id,
      notifType: request.urgency === "emergency" ? "emergency" : "nearby_requests",
    },
  };
}

function pushOptions(urgency?: string): webpush.RequestOptions {
  return {
    urgency: urgency === "emergency" || urgency === "high" ? "high" : "normal",
    TTL: 86400,
  };
}

function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Profile promises "You'll receive requests from within this radius", but
 * nearby alerts used only the caller's fixed radius (5/10/15 mi), so a
 * helper who set a 1-mile service radius still got alerts 5 miles away.
 * Emergency alerts bypass the radius, like every other preference gate.
 * Missing/invalid setting = no extra restriction beyond the caller radius
 * (schema default 10 mi is >= every non-emergency caller radius).
 */
export function withinServiceRadius(
  distanceMiles: number,
  serviceRadiusMiles: number | null | undefined,
  isEmergency: boolean,
): boolean {
  if (isEmergency) return true;
  if (serviceRadiusMiles == null || !Number.isFinite(serviceRadiusMiles) || serviceRadiusMiles <= 0) return true;
  if (!Number.isFinite(distanceMiles)) return false;
  return distanceMiles <= serviceRadiusMiles;
}

/**
 * Helper-broadcast recipients must be approved, in-good-standing accounts
 * with helper mode on. Nearby/all-helper alerts carry the request title,
 * and only approved accounts may claim — a pending/denied/suspended helper
 * (helper_mode_active can predate the decision) must not receive request
 * titles by push or emergency email. Targeted sendPushToUser notices
 * (settlement/safety/approval) are unaffected. Fail closed on lookup error.
 */
export async function filterApprovedHelperIds(userIds: number[]): Promise<Set<number>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Set();
  try {
    const rows = await db
      .select({
        id: usersTable.id,
        helper_mode_active: usersTable.helper_mode_active,
        approval_status: usersTable.approval_status,
        is_suspended: usersTable.is_suspended,
        trust_score: usersTable.trust_score,
        deletion_status: usersTable.deletion_status,
      })
      .from(usersTable)
      .where(inArray(usersTable.id, unique));
    return new Set(
      rows
        .filter((r) => r.helper_mode_active && isApprovedWsActor(r))
        .map((r) => r.id),
    );
  } catch (err) {
    logger.warn({ err }, "push: helper standing lookup failed — skipping helper broadcast");
    return new Set();
  }
}

/**
 * Helper-broadcast recipients must not be in a blocked pair with the
 * requester. Claim/join and authenticated discovery already bar blocked
 * pairs, so a nearby/emergency push or email carrying the request title
 * would defeat the block and leak the requester's activity to the person
 * they blocked (or who blocked them). Payloads without a requestId are
 * generic broadcasts with no requester to check against. A request that
 * no longer exists, or a failed lookup, fails closed like the standing
 * filter above.
 */
export async function filterHelpersNotBlockedFromRequester(
  helperIds: number[],
  payload: PushPayload,
): Promise<Set<number>> {
  const unique = [...new Set(helperIds)];
  if (unique.length === 0) return new Set();
  if (payload.requestId == null) return new Set(unique);
  try {
    const [request] = await db
      .select({ requester_id: requestsTable.requester_id })
      .from(requestsTable)
      .where(eq(requestsTable.id, payload.requestId))
      .limit(1);
    if (!request) return new Set();
    const blocked = await blockedUserIdsAgainst(unique, [request.requester_id]);
    return new Set(unique.filter((id) => id !== request.requester_id && !blocked.has(id)));
  } catch (err) {
    logger.warn({ err }, "push: blocked-pair lookup failed — skipping helper broadcast");
    return new Set();
  }
}

/**
 * Discovery push classes carry other members' activity (Exchange listing
 * titles + neighborhoods in the activity alert and weekly digest,
 * community activity, nearby request titles). Their HTTP surfaces mount
 * requireApproved, so a pending/denied/suspended account that opted in
 * before the decision must not keep receiving them by push or email
 * fallback. Own-account notices (task coordination, wallet, pledge
 * reminders, messages, admin alerts, emergency, Nia check-in) keep their
 * existing audience. Enforced centrally in sendPushToUser so every
 * selector (activity candidates, digest recipients) is covered;
 * helper-broadcast paths already filter approved helpers.
 */
export function pushTypeRequiresApprovedRecipient(notifType: NotificationType): boolean {
  return notifType === "exchange"
    || notifType === "exchange_digest"
    || notifType === "community"
    || notifType === "nearby_requests";
}

async function recipientMayReceiveDiscoveryPush(userId: number): Promise<boolean> {
  try {
    const [recipient] = await db
      .select({
        approval_status: usersTable.approval_status,
        is_suspended: usersTable.is_suspended,
        trust_score: usersTable.trust_score,
        deletion_status: usersTable.deletion_status,
      })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    return isApprovedWsActor(recipient);
  } catch (err) {
    // Fail closed: discovery content must not leak because the standing
    // lookup failed.
    logger.warn({ err, user_id: userId }, "push: recipient standing lookup failed — discovery push skipped");
    return false;
  }
}

async function getSubsForUser(userId: number): Promise<webpush.PushSubscription[]> {
  const rows = await db
    .select({ subscription: pushSubscriptionsTable.subscription })
    .from(pushSubscriptionsTable)
    .where(eq(pushSubscriptionsTable.user_id, userId));
  return rows.map(r => r.subscription as unknown as webpush.PushSubscription);
}

/**
 * Deliver to a set of push subscriptions.
 * Returns the count of successful deliveries.
 */
export async function deliverToSubs(
  subs: webpush.PushSubscription[],
  payload: PushPayload,
  ownerUserId: number,
): Promise<number> {
  if (!VAPID_PUBLIC || !VAPID_PRIVATE || subs.length === 0) return 0;
  const data = JSON.stringify(payload);
  const opts = pushOptions(payload.urgency);
  let delivered = 0;
  await Promise.allSettled(
    subs.map(sub =>
      webpush.sendNotification(sub, data, opts)
        .then(() => { delivered++; })
        .catch(async err => {
          // 404/410 both mean the endpoint is no longer usable. Treat the
          // subscription as invalid and remove it so future sends do not
          // repeatedly retry a dead browser registration.
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 404 || statusCode === 410) {
            await db.delete(pushSubscriptionsTable)
              .where(and(
                eq(pushSubscriptionsTable.user_id, ownerUserId),
                eq(pushSubscriptionsTable.endpoint, sub.endpoint),
              ))
              .catch(() => {
                logger.warn(
                  { ownerUserId, statusCode },
                  "push: invalid subscription cleanup failed",
                );
              });
          } else {
            logger.warn(
              { ownerUserId, statusCode },
              "push: subscription delivery failed",
            );
          }
        })
    )
  );
  return delivered;
}

/**
 * Return true if this user has opted in to this notification type.
 * Emergency, active pickup coordination, and nia_checkin types are never
 * blocked by optional notification pause. Optional discovery categories are
 * gated here on the server; the client is never authoritative.
 * Missing settings row = all defaults = allow.
 */
async function userAllowsNotif(
  userId: number,
  payload: PushPayload
): Promise<boolean> {
  const notifType = payload.notifType;
  if (!notifType) {
    logger.error({ userId }, "push: missing notification type — skipping delivery");
    return false;
  }
  // These types are never gated
  if (notifType === "emergency" || notifType === "task_accepted" || notifType === "nia_checkin" || notifType === "messages" || notifType === "admin_alerts") return true;

  const rows = await db
    .select({
      notif_nearby_requests: userSettingsTable.notif_nearby_requests,
      notif_task_accepted: userSettingsTable.notif_task_accepted,
      notif_wallet_updates: userSettingsTable.notif_wallet_updates,
      notif_pledge_reminders: userSettingsTable.notif_pledge_reminders,
      notif_community_activity: userSettingsTable.notif_community_activity,
      notif_emergency: userSettingsTable.notif_emergency,
      notif_exchange_activity: userSettingsTable.notif_exchange_activity,
      notif_exchange_digest: userSettingsTable.notif_exchange_digest,
      notif_exchange_needs: userSettingsTable.notif_exchange_needs,
      notif_exchange_offers: userSettingsTable.notif_exchange_offers,
      notif_exchange_goods: userSettingsTable.notif_exchange_goods,
      notif_exchange_services: userSettingsTable.notif_exchange_services,
      notif_exchange_urgent_aid: userSettingsTable.notif_exchange_urgent_aid,
      notif_optional_paused: userSettingsTable.notif_optional_paused,
    })
    .from(userSettingsTable)
    .where(eq(userSettingsTable.user_id, userId))
    .limit(1);

  // No settings row = schema defaults: nearby/wallet/pledge on, but the
  // opt-in discovery types (community/exchange/digest) stay off until the
  // member turns them on — a missing row must not opt anyone in.
  if (rows.length === 0) {
    return notifType !== "community" && notifType !== "exchange" && notifType !== "exchange_digest";
  }

  const s = rows[0];
  const optionalPaused = s.notif_optional_paused ?? false;
  if (optionalPaused && ["nearby_requests", "community", "exchange", "exchange_digest"].includes(notifType ?? "")) {
    return false;
  }
  switch (notifType) {
    case "nearby_requests": return s.notif_nearby_requests ?? true;
    case "wallet":          return s.notif_wallet_updates ?? true;
    case "pledge_reminders": return s.notif_pledge_reminders ?? true;
    case "community":       return s.notif_community_activity ?? false;
    case "exchange":
    case "exchange_digest": {
      const baseAllowed = notifType === "exchange"
        ? (s.notif_exchange_activity ?? false)
        : (s.notif_exchange_digest ?? false);
      if (!baseAllowed) return false;
      if (payload.exchangeUrgentAid) return s.notif_exchange_urgent_aid ?? true;
      const listingTypeAllowed = payload.exchangeListingType === "need"
        ? (s.notif_exchange_needs ?? true)
        : payload.exchangeListingType === "offer"
          ? (s.notif_exchange_offers ?? true)
          : true;
      const resourceTypeAllowed = payload.exchangeResourceType === "goods"
        ? (s.notif_exchange_goods ?? true)
        : payload.exchangeResourceType === "services"
          ? (s.notif_exchange_services ?? true)
          : true;
      return listingTypeAllowed && resourceTypeAllowed;
    }
    default:                return true;
  }
}

/**
 * Send push to a specific user, falling back to email if:
 *   • VAPID keys are not configured, OR
 *   • the user has no active push subscriptions
 * Respects the user's notif_* preferences from user_settings.
 * Emergency, essential task coordination, and Nia check-in types bypass
 * optional preference gates.
 */
export async function sendPushToUser(
  userId: number,
  payload: PushPayload,
  options?: { fallbackEmail?: string; fallbackEmailSubject?: string }
): Promise<PushDeliveryResult> {
  // Discovery classes are approved-only (see
  // pushTypeRequiresApprovedRecipient); check standing before
  // preferences so a non-approved recipient gets neither push nor the
  // email fallback below.
  if (
    payload.notifType
    && pushTypeRequiresApprovedRecipient(payload.notifType)
    && !(await recipientMayReceiveDiscoveryPush(userId))
  ) {
    logger.debug({ userId, notifType: payload.notifType }, "push: skipped — discovery push requires approved recipient");
    return {
      status: "skipped",
      attemptedSubscriptions: 0,
      deliveredSubscriptions: 0,
      fallbackEmailSent: false,
    };
  }
  // Check user's notification preference first
  if (!(await userAllowsNotif(userId, payload))) {
    logger.debug({ userId, notifType: payload.notifType }, "push: skipped — user opted out");
    return {
      status: "skipped",
      attemptedSubscriptions: 0,
      deliveredSubscriptions: 0,
      fallbackEmailSent: false,
    };
  }

  const subs = await getSubsForUser(userId);
  if (subs.length === 0) {
    if (options?.fallbackEmail) {
      const fallbackEmailSent = await sendAlertEmail({
        to: options.fallbackEmail,
        subject: options.fallbackEmailSubject ?? payload.title,
        title: payload.title,
        body: payload.body,
      }).then(() => true).catch(() => false);
      return {
        status: fallbackEmailSent ? "email_fallback" : "no_subscriptions",
        attemptedSubscriptions: 0,
        deliveredSubscriptions: 0,
        fallbackEmailSent,
      };
    }
    return {
      status: "no_subscriptions",
      attemptedSubscriptions: 0,
      deliveredSubscriptions: 0,
      fallbackEmailSent: false,
    };
  }

  if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
    if (options?.fallbackEmail) {
      const fallbackEmailSent = await sendAlertEmail({
        to: options.fallbackEmail,
        subject: options.fallbackEmailSubject ?? payload.title,
        title: payload.title,
        body: payload.body,
      }).then(() => true).catch(() => false);
      return {
        status: fallbackEmailSent ? "email_fallback" : "disabled",
        attemptedSubscriptions: 0,
        deliveredSubscriptions: 0,
        fallbackEmailSent,
      };
    }
    return {
      status: "disabled",
      attemptedSubscriptions: 0,
      deliveredSubscriptions: 0,
      fallbackEmailSent: false,
    };
  }

  const delivered = await deliverToSubs(subs, payload, userId);

  if (delivered === 0 && options?.fallbackEmail) {
    logger.info({ userId }, "push: no delivery — falling back to email");
    const fallbackEmailSent = await sendAlertEmail({
      to: options.fallbackEmail,
      subject: options.fallbackEmailSubject ?? payload.title,
      title: payload.title,
      body: payload.body,
    }).then(() => true).catch(() => false);
    return {
      status: fallbackEmailSent ? "email_fallback" : "failed",
      attemptedSubscriptions: subs.length,
      deliveredSubscriptions: delivered,
      fallbackEmailSent,
    };
  }

  return {
    status: delivered > 0 ? "delivered" : "failed",
    attemptedSubscriptions: subs.length,
    deliveredSubscriptions: delivered,
    fallbackEmailSent: false,
  };
}

/**
 * Send push to multiple users, with optional per-user email fallback.
 * Fetches each user's email from DB automatically when `emailFallback: true`.
 * Each user's notification preferences are checked individually.
 */
export async function sendPushToUsers(
  userIds: number[],
  payload: PushPayload,
  options?: { emailFallback?: boolean }
): Promise<void> {
  if (userIds.length === 0) return;

  let emailMap: Map<number, string> = new Map();
  if (options?.emailFallback) {
    const users = await db
      .select({ id: usersTable.id, email: usersTable.email })
      .from(usersTable);
    emailMap = new Map(users.map(u => [u.id, u.email]));
  }

  await Promise.allSettled(
    userIds.map(id =>
      sendPushToUser(id, payload, options?.emailFallback ? {
        fallbackEmail: emailMap.get(id),
        fallbackEmailSubject: payload.title,
      } : undefined)
    )
  );
}

/**
 * Send a push notification to helpers within `radiusMiles` of (lat, lng).
 * Only helpers with helper_mode_active = true and a stored location are considered.
 * Each helper's notif_nearby_requests preference is now respected.
 *
 * BUG-15a FIX: Previously never checked notif_* flags from user_settings —
 * every helper in radius received every notification regardless of their
 * notification preferences. Now uses userAllowsNotif() per helper.
 * Emergency urgency bypasses the preference gate (consistent with the rest
 * of the codebase's "emergency overrides everything" design intent).
 */
export async function sendPushToNearbyHelpers(
  lat: number,
  lng: number,
  radiusMiles: number,
  payload: PushPayload,
  excludeUserId?: number
): Promise<void> {
  const isEmergency = payload.notifType === "emergency";
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
    // No VAPID keys — email all active helpers as fallback for emergency
    if (isEmergency) {
      const helpers = await db
        .select({ id: usersTable.id, email: usersTable.email })
        .from(usersTable)
        .where(eq(usersTable.helper_mode_active, true));
      const approvedIds = await filterApprovedHelperIds(helpers.map(h => h.id));
      const notBlockedIds = await filterHelpersNotBlockedFromRequester(
        helpers.filter(h => approvedIds.has(h.id)).map(h => h.id), payload);
      await Promise.allSettled(
        helpers.filter(h => h.id !== excludeUserId && notBlockedIds.has(h.id)).map(h =>
          sendAlertEmail({
            to: h.email,
            subject: `🚨 Emergency request near you: ${payload.title}`,
            title: payload.title,
            body: payload.body,
          })
        )
      );
    }
    return;
  }

  // Push the radius filter into the DB instead of pulling every active
  // helper and filtering in JS — as the helper base grows, a full-table
  // scan here becomes the slow path on every new request. ST_DWithin
  // against users.geog (kept in sync with lat/lng by trg_users_sync_geog,
  // migration 0052, and indexed by users_geog_gix, a GiST index) turns
  // this into an index scan. Falls back to the old JS Haversine filter
  // if PostGIS/geog isn't available (dev DB without the extension).
  const radiusMeters = radiusMiles * 1609.344;
  let nearbyHelpers: { id: number; lat: number | null; lng: number | null; email: string }[];
  try {
    const rows = await db.execute(sql`
      SELECT id, lat, lng, email
      FROM users
      WHERE helper_mode_active = true
        AND geog IS NOT NULL
        AND ST_DWithin(
          ST_MakePoint(${lng}, ${lat})::geography,
          geog,
          ${radiusMeters}
        )
    `);
    nearbyHelpers = rows.rows as { id: number; lat: number | null; lng: number | null; email: string }[];
  } catch (geoErr) {
    logger.warn(
      { error_type: geoErr instanceof Error ? geoErr.name : typeof geoErr },
      "sendPushToNearbyHelpers: PostGIS unavailable, falling back to Haversine",
    );
    const helpers = await db
      .select({ id: usersTable.id, lat: usersTable.lat, lng: usersTable.lng, email: usersTable.email })
      .from(usersTable)
      .where(eq(usersTable.helper_mode_active, true));
    nearbyHelpers = helpers
      .filter(h => h.lat != null && h.lng != null)
      .filter(h => haversineMiles(lat, lng, h.lat!, h.lng!) <= radiusMiles);
  }

  if (excludeUserId != null) nearbyHelpers = nearbyHelpers.filter(h => h.id !== excludeUserId);
  const approvedNearbyIds = await filterApprovedHelperIds(nearbyHelpers.map(h => h.id));
  const notBlockedNearbyIds = await filterHelpersNotBlockedFromRequester(
    nearbyHelpers.filter(h => approvedNearbyIds.has(h.id)).map(h => h.id), payload);
  nearbyHelpers = nearbyHelpers.filter(h => notBlockedNearbyIds.has(h.id));
  if (nearbyHelpers.length === 0) return;

  // Honor each helper's saved service radius for non-emergency alerts.
  if (!isEmergency) {
    const settingsRows = await db
      .select({ user_id: userSettingsTable.user_id, service_radius_miles: userSettingsTable.service_radius_miles })
      .from(userSettingsTable)
      .where(inArray(userSettingsTable.user_id, nearbyHelpers.map(h => h.id)));
    const radiusByHelper = new Map(settingsRows.map(r => [r.user_id, r.service_radius_miles]));
    nearbyHelpers = nearbyHelpers.filter(h =>
      h.lat != null && h.lng != null &&
      withinServiceRadius(haversineMiles(lat, lng, h.lat, h.lng), radiusByHelper.get(h.id), false));
    if (nearbyHelpers.length === 0) return;
  }

  // Deliver push + email fallback for each nearby helper in parallel
  // Each helper's notif preference is checked (emergency bypasses)
  await Promise.allSettled(
    nearbyHelpers.map(async h => {
      // Check notification preference — emergency always goes through
      if (!isEmergency && !(await userAllowsNotif(h.id, payload))) {
        return; // helper opted out of this notification type
      }
      const subs = await getSubsForUser(h.id);
      const delivered = await deliverToSubs(subs, payload, h.id);
      if (delivered === 0 && isEmergency && h.email) {
        await sendAlertEmail({
          to: h.email,
          subject: `🚨 Emergency request near you: ${payload.title}`,
          title: payload.title,
          body: `${payload.body}\n\nOpen the Niakofa app to respond.`,
        }).catch(() => {
          logger.error(
            { helperId: h.id },
            "push: emergency email fallback failed",
          );
        });
      }
    })
  );
}

/** Broadcast fallback: approved, in-good-standing helpers only (see filterApprovedHelperIds). */
export async function sendPushToAllHelpers(payload: PushPayload): Promise<void> {
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) return;

  const rows = await db
    .select({
      user_id: pushSubscriptionsTable.user_id,
      subscription: pushSubscriptionsTable.subscription,
    })
    .from(pushSubscriptionsTable);
  const subscriptionsByUser = new Map<number, webpush.PushSubscription[]>();
  for (const row of rows) {
    const subscriptions = subscriptionsByUser.get(row.user_id) ?? [];
    subscriptions.push(row.subscription as unknown as webpush.PushSubscription);
    subscriptionsByUser.set(row.user_id, subscriptions);
  }
  const approvedIds = await filterApprovedHelperIds([...subscriptionsByUser.keys()]);
  const notBlockedIds = await filterHelpersNotBlockedFromRequester(
    [...subscriptionsByUser.keys()].filter((id) => approvedIds.has(id)), payload);
  await Promise.allSettled(
    [...subscriptionsByUser]
      .filter(([userId]) => notBlockedIds.has(userId))
      .map(async ([userId, subs]) => {
        if (!(await userAllowsNotif(userId, payload))) return;
        await deliverToSubs(subs, payload, userId);
      }),
  );
}

export default router;
