import { Router, type Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireAuth, requireApproved } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { isActiveApprovedAdmin } from "../lib/admin-standing";
import { logHandledFailure } from "../lib/handled-failure";
import { db, requestsTable, usersTable, transactionsTable, stripeAccountsTable, disputesTable, payoutOperationsTable, paymentTransactionsTable, requestHelpersTable, userSettingsTable, businessesTable, businessMembersTable, systemSettingsTable, communityPoolLedgerTable, ratingsTable, hubCommunityLeadersTable, chatMessagesTable, reportsTable } from "@workspace/db";
import { scheduledPaymentsTable, mediaAssetsTable, requestMessageAttachmentsTable } from "@workspace/db/schema";
import { eq, and, isNull, sql, inArray, desc, or, isNotNull } from "drizzle-orm";
import {
  GetRequestsQueryParams,
  GetRequestParams,
  CreateRequestBody,
  UpdateRequestParams,
  UpdateRequestBody,
  ClaimRequestParams,
  CompleteRequestParams,
  CompleteRequestBody,
  GetNearbyRequestsQueryParams,
  MarkEnRouteParams,
  MarkArrivedParams,
} from "@workspace/api-zod";
import { broadcast, broadcastRequestEvent, sendToUser, sendToRequestParticipants } from "../lib/ws-hub";
import { requestCreationLimiter, requestClaimLimiter, adminLimiter } from "../middlewares/rate-limit";
import { resolveRequestPaymentType } from "../lib/request-payment-type";
import { enqueuePayoutRetry } from "../lib/queue";
import { sendPushToNearbyHelpers, sendPushToAllHelpers, sendPushToUser, nearbyRequestAlert, type PushPayload } from "./push";
import { payHelpersFromPool, getGuaranteedMinimum, getUnrestrictedPoolBalance, getPoolBalance, getPoolReservePolicy, getHourlyMinimumRate, isPoolEnabled, maybeAlertLowBalance, roundMoney, resolveHelperClaimScope } from "../lib/community-pool";
import { checkPifReserve } from "../lib/pool-reserve";
import { withPifReserveLock } from "../lib/pif-reserve-lock";
import { broadcastLeaderboardUpdate } from "./leaderboard";
import { getTrustTier, meetsQualityGate, TIER_RANK, isSensitiveCategory, evaluateSensitiveHelperGate } from "@workspace/trust-tiers";
import { activeHubLeadershipBonus, isFeatureEnabled } from "../lib/launch-flags";
import {
  canViewExactEmergencyRequestLocation,
  containsEmergencyRequestLocation,
  sanitizeRequestHttpPayload,
  type EmergencyRequestLocationViewer,
} from "../lib/helper-tracking";
import { fuzzRequestCoordinates } from "../lib/request-location";
import { toNonParticipantRequest, toPublicNearbyRequest } from "../lib/request-nearby-public";
import { toParticipantRequest } from "../lib/request-participant-public";
import { canReadRequestDetail, requestListScope } from "../lib/request-read-access";
import { discoverableRequesterCondition } from "../lib/request-discovery-standing";
import { isApprovedWsActor } from "../lib/ws-actor-standing";
import { helpChainLeaveRemovedMembership } from "../lib/help-chain-leave";
import type { TrustTier } from "@workspace/trust-tiers";
import { stripTags } from "../lib/sanitize";
import { logger } from "../lib/logger";
import { getStripeSecretKey } from "../lib/stripe-config";
import { cancellationFeesEnabled, settleRequestCancellation } from "../lib/cancellation-settlement";
import { CANCELLATION_POLICY_VERSION, checkNoShowEvidence } from "../lib/cancellation-policy";
import { isCompletedActivityHidden } from "../lib/activity-sharing";
import { TipWalletBody, isExactCentAmount } from "../lib/money-amounts";
import { CURRENT_TOS_VERSION } from "../lib/tos-waiver";
import { evaluateArrivalEvidence } from "../lib/arrival-gate";
import { evaluatePayoutOnboardingGate } from "../lib/payout-onboarding-gate";
import { evaluatePayoutRelease } from "../lib/payout-release-policy";
import { ACTIVE_DISPUTE_STATUSES } from "../lib/dispute-cashout-hold";
import { sendReceipt } from "../lib/mailer";
import { moderatePostText, moderateRequestText, moderationStorage, isHeldRequestModeration } from "../lib/post-moderation";
import { recordContentModerationEvent } from "../lib/content-moderation-audit";
import { blockedRequestDiscoveryExclusion, isBlockedBetween, requestChatCounterpartId } from "../lib/user-blocks";
import { validateRequestCreateFields } from "../lib/request-create-validation";
import { findOutstandingPifFront, PIF_IN_FLIGHT_STATUSES } from "../lib/pif-outstanding-front";
import { evaluatePifFrontThrottle, pifRequiredReserveDollars } from "../lib/pif-pool-health-throttle";
import { evaluatePifWeeklyCap, PIF_WEEKLY_WINDOW_DAYS, sumPifFrontsInWindow } from "../lib/pif-weekly-cap";
import { getApprovedSponsorAllocations, getApprovedSponsorFundingByRequestIds } from "../lib/request-sponsor-funding";
import { planPifFront } from "../lib/pif-waterfall";
import { resolvePifAmounts } from "../lib/request-pif-amounts";
import { classifyTipKeyReuse, isValidTipOperationKey } from "../lib/tip-idempotency";
import { classifyPledgeRepayKeyReuse } from "../lib/pledge-repay-idempotency";
import Stripe from "stripe";
import type { repaymentPlansTable as RepaymentPlansTable } from "@workspace/db";
import { deleteAsset, putAsset, streamOrRedirectAsset } from "../lib/storage";
import { hasExpectedSignature } from "../lib/media-validation";
import { isMediaPlatformV21Enabled } from "../lib/media-platform";
import { enqueueMediaAssetProcessing } from "../lib/mediaProcessingQueue";
import { mediaProcessingQueue } from "../lib/queue";

// Lazy Stripe client — null when STRIPE_SECRET_KEY is not configured
const _STRIPE_SK = getStripeSecretKey();
const _stripe = _STRIPE_SK
  ? new Stripe(_STRIPE_SK, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion })
  : null;

const router = Router();

/**
 * A request stays "open" when its requester is later denied, suspended, or
 * banned — moderation flips the account, not the request row. Claiming (or
 * joining the help chain) grants participant contact and matched-location
 * access, so re-check the requester's standing at match time, the same
 * approved-only bar Exchange pickup applies to both accounts. Generic
 * "not available" at call sites so the response never reveals the
 * requester's standing. Fail closed on lookup error.
 */
async function requesterStandingAllowsMatch(requesterId: number): Promise<boolean> {
  try {
    const [requester] = await db
      .select({
        approval_status: usersTable.approval_status,
        is_suspended: usersTable.is_suspended,
        trust_score: usersTable.trust_score,
        deletion_status: usersTable.deletion_status,
      })
      .from(usersTable)
      .where(eq(usersTable.id, requesterId))
      .limit(1);
    return isApprovedWsActor(requester);
  } catch (err) {
    logger.warn({ err, requester_id: requesterId }, "requester standing lookup failed — match barred");
    return false;
  }
}

// Arrival GPS is retained internally for cancellation evidence. Emergency
// destinations also default to fuzzed coordinates unless the authenticated
// viewer is the requester, an active admin, or an eligible matched helper.
router.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  let viewerPromise: Promise<EmergencyRequestLocationViewer | null> | undefined;
  const loadViewer = () => {
    if (!Number.isSafeInteger(req.authenticatedUserId) || !req.authenticatedUserId || req.authenticatedUserId <= 0) {
      return Promise.resolve(null);
    }
    viewerPromise ??= Promise.resolve()
      .then(() => db
        .select({
          id: usersTable.id,
          is_admin: usersTable.is_admin,
          approval_status: usersTable.approval_status,
          is_suspended: usersTable.is_suspended,
          deletion_status: usersTable.deletion_status,
          trust_score: usersTable.trust_score,
        })
        .from(usersTable)
        .where(eq(usersTable.id, req.authenticatedUserId!))
        .limit(1))
      .then(([viewer]) => viewer ?? null)
      .catch((error: unknown) => {
        logger.warn(
          { error_type: error instanceof Error ? error.name : typeof error },
          "Emergency request location audience lookup failed; exact coordinates withheld",
        );
        return null;
      });
    return viewerPromise;
  };

  res.json = ((body: unknown) => {
    const emergencyCoordinatesAlreadyFuzzed = res.locals.requestEmergencyCoordinatesAlreadyFuzzed === true;
    const serialize = (viewer: EmergencyRequestLocationViewer | null) =>
      sanitizeRequestHttpPayload(body, viewer, { emergencyCoordinatesAlreadyFuzzed });
    if (emergencyCoordinatesAlreadyFuzzed || !containsEmergencyRequestLocation(body)) {
      return originalJson(serialize(null));
    }
    if (!req.authenticatedUserId) return originalJson(serialize(null));
    void loadViewer().then((viewer) => {
      if (!res.headersSent) originalJson(serialize(viewer));
    });
    return res;
  }) as Response["json"];
  next();
});

const MAX_REQUEST_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_REQUEST_ATTACHMENT_DATA_URL_LENGTH = 7_500_000;
const REQUEST_ATTACHMENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "application/pdf",
]);
const REQUEST_ATTACHMENT_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "application/pdf": "pdf",
};

type DecodedRequestAttachment = {
  buffer: Buffer;
  mimeType: string;
  originalName: string | null;
  altText: string | null;
};

function parseRequestAttachment(value: unknown): DecodedRequestAttachment | { error: string } {
  if (!value || typeof value !== "object") {
    return { error: "An attachment object is required." };
  }
  const candidate = value as Record<string, unknown>;
  const dataUrl = candidate.data_url;
  if (typeof dataUrl !== "string" || dataUrl.length > MAX_REQUEST_ATTACHMENT_DATA_URL_LENGTH) {
    return { error: "Attachment data is missing or too large." };
  }
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match || !REQUEST_ATTACHMENT_TYPES.has(match[1])) {
    return { error: "Unsupported attachment type." };
  }
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > MAX_REQUEST_ATTACHMENT_BYTES || !hasExpectedSignature(buffer, match[1])) {
    return { error: "Attachment is empty, too large, or has invalid file contents." };
  }
  const originalName = typeof candidate.original_name === "string"
    ? candidate.original_name.trim().slice(0, 255) || null
    : null;
  const altText = typeof candidate.alt_text === "string"
    ? candidate.alt_text.trim().slice(0, 200) || null
    : null;
  return { buffer, mimeType: match[1], originalName, altText };
}

function requestAttachmentType(mimeType: string): string {
  if (mimeType.startsWith("image/")) return "photo";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return "document";
}

// ─── Pin-coordinate fuzzing ───────────────────────────────────────────────────
// Browsing helpers see a ~100 m neighbourhood-level pin, not the requester's
// exact address. Full precision is only returned via GET /requests/:id — which
// a helper reaches after claiming (the claim flow navigates there).
//
// The jitter is deterministic (seeded by request ID) so the pin is stable
// across map refreshes and doesn't appear to "jump". Exact emergency
// destinations are provided only by request-scoped authorized responses.
//
// Math: 0.001° lat ≈ 111 m; 0.001° lng ≈ 111 m × cos(lat).
// Exported so a regression test can assert the map's privacy fuzzing
// behavior directly (deterministic and bounded) without
// spinning up the full route + DB mock.
export { fuzzRequestCoordinates as fuzzCoordinates };

function distanceMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseQueryNumber(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") return NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

router.get("/requests/stats", async (_req, res) => {
  // All counts done in the DB — never load the full table into memory.
  const [openRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(requestsTable)
    .where(eq(requestsTable.status, "open"));

  const [completedRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(requestsTable)
    .where(eq(requestsTable.status, "completed"));

  const [recentRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(requestsTable)
    .where(
      and(
        eq(requestsTable.status, "completed"),
        sql`${requestsTable.completed_at} > NOW() - INTERVAL '24 hours'`
      )
    );

  const [pledgeRow] = await db
    .select({ total: sql<number>`COALESCE(SUM(pledge_paid), 0)::float` })
    .from(requestsTable);

  const categoryRows = await db
    .select({ category: requestsTable.category, count: sql<number>`COUNT(*)::int` })
    .from(requestsTable)
    .groupBy(requestsTable.category);

  const [helperRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(usersTable)
    .where(eq(usersTable.helper_mode_active, true));

  return res.json({
    total_open: openRow?.count ?? 0,
    total_completed: completedRow?.count ?? 0,
    total_helpers_online: helperRow?.count ?? 0,
    requests_by_category: categoryRows.map(r => ({ category: r.category, count: r.count })),
    recent_completions: recentRow?.count ?? 0,
    total_pledge_volume: pledgeRow?.total ?? 0,
  });
});

router.get("/requests/nearby", async (req, res) => {
  const parsed = GetNearbyRequestsQueryParams.safeParse({
    lat: parseFloat(req.query.lat as string),
    lng: parseFloat(req.query.lng as string),
    radius_miles: req.query.radius_miles ? parseFloat(req.query.radius_miles as string) : 5,
  });
  if (!parsed.success) return res.status(400).json({ error: "lat and lng are required" });
  const { lat, lng, radius_miles } = parsed.data;
  const radius = radius_miles ?? 5;

  // limit: caller can request up to 200 rows; default 100. This prevents a
  // hard ceiling from silently hiding valid nearby requests in dense areas
  // while still bounding payload size. Bug fixed: parseInt("abc") returns
  // NaN, and NaN || 100 silently returns 100 instead of a 400, giving
  // callers wrong results they can't detect.
  let limit = 100;
  if (req.query.limit !== undefined) {
    const parsedLimit = parseInt(req.query.limit as string, 10);
    if (isNaN(parsedLimit) || parsedLimit < 1) {
      return res.status(400).json({ error: "limit must be a positive integer" });
    }
    limit = Math.min(parsedLimit, 200);
  }

  const radiusMeters = radius * 1609.344;
  // The request pin can move up to about 160m after fuzzing. Fetch a bounded
  // candidate buffer, then apply radius membership and ordering to the same
  // approximate coordinates that the client receives.
  const candidateRadiusMeters = Math.max(0, radiusMeters) + 200;
  const candidateLimit = Math.min(2000, limit * 10);

  // PostGIS ST_DWithin against the indexed geog column (kept in sync with
  // lat/lng by trg_help_requests_sync_geog, migration 0052; indexed by
  // help_requests_geog_gix, a GiST index) — pushes the radius filter and
  // sort into the DB instead of pulling every open request and computing
  // Haversine distance in JS for each one. Falls back to the old JS
  // Haversine path if PostGIS/geog isn't available (e.g. a dev DB without
  // the extension), so this endpoint never hard-fails on missing PostGIS.
  let nearby: (typeof requestsTable.$inferSelect)[];
  try {
    const nearbyRows = await db.execute(sql`
      SELECT hr.*
      FROM help_requests hr
      WHERE hr.status = 'open'
        AND hr.moderation_status = 'approved'
        AND EXISTS (
          SELECT 1 FROM users u
          WHERE u.id = hr.requester_id
            AND u.approval_status = 'approved'
            AND u.is_suspended = false
            AND (u.trust_score IS NULL OR u.trust_score > -1)
            AND (u.deletion_status IS NULL OR u.deletion_status = 'active')
        )
        AND hr.geog IS NOT NULL
        AND ST_DWithin(
          ST_MakePoint(${lng}, ${lat})::geography,
          hr.geog,
          ${candidateRadiusMeters}
        )
      ORDER BY
        CASE hr.urgency
          WHEN 'emergency' THEN 0
          WHEN 'high'      THEN 1
          WHEN 'medium'    THEN 2
          ELSE                  3
        END,
        hr.id
      LIMIT ${candidateLimit}
    `);
    nearby = nearbyRows.rows as (typeof requestsTable.$inferSelect)[];
  } catch (geoErr) {
    // PostGIS not available — fall back to Haversine in JS.
    // This is slower (full table scan) but keeps the endpoint functional.
    logger.warn(
      { error_type: geoErr instanceof Error ? geoErr.name : typeof geoErr },
      "nearby: PostGIS unavailable, falling back to Haversine",
    );
    const allOpen = (await db.select().from(requestsTable).where(and(
      eq(requestsTable.status, "open"),
      eq(requestsTable.moderation_status, "approved"),
      discoverableRequesterCondition(requestsTable.requester_id),
    )));
    nearby = allOpen
      .filter(r => distanceMiles(lat, lng, r.lat, r.lng) <= candidateRadiusMeters / 1609.344)
      .sort((a, b) => {
        const urgencyOrder: Record<string, number> = { emergency: 0, high: 1, medium: 2, low: 3 };
        const urgencyDiff = (urgencyOrder[a.urgency] ?? 2) - (urgencyOrder[b.urgency] ?? 2);
        return urgencyDiff || a.id - b.id;
      })
      .slice(0, candidateLimit);
  }

  const approximateNearby = nearby
    .map((requestRow) => {
      const coordinates = fuzzRequestCoordinates(requestRow.lat, requestRow.lng, requestRow.id, requestRow.urgency);
      return {
        ...requestRow,
        ...coordinates,
        distance_miles: distanceMiles(lat, lng, coordinates.lat, coordinates.lng),
      };
    })
    .filter((requestRow) => requestRow.distance_miles <= radius)
    .sort((a, b) => {
      const urgencyOrder: Record<string, number> = { emergency: 0, high: 1, medium: 2, low: 3 };
      const urgencyDiff = (urgencyOrder[a.urgency] ?? 2) - (urgencyOrder[b.urgency] ?? 2);
      return urgencyDiff || a.distance_miles - b.distance_miles;
    })
    .slice(0, limit);

  const userIds = [...new Set(approximateNearby.map(r => r.requester_id))];
  const users = userIds.length > 0
    ? await db.select({ id: usersTable.id, name: usersTable.name, avatar_url: usersTable.avatar_url })
        .from(usersTable)
        .where(sql`${usersTable.id} = ANY(ARRAY[${sql.join(userIds.map(id => sql`${id}`), sql`, `)}]::int[])`)
    : [];
  const userMap = Object.fromEntries(users.map(u => [u.id, u]));

  res.locals.requestEmergencyCoordinatesAlreadyFuzzed = true;
  // Allowlist only — spreading the raw row leaked geog (exact point),
  // hardship notes, Stripe travel-auth ids, and operation keys publicly.
  return res.json(approximateNearby.map(r => toPublicNearbyRequest({
    ...r,
    requester_name: userMap[r.requester_id]?.name ?? null,
    requester_avatar: userMap[r.requester_id]?.avatar_url ?? null,
  })));
});

router.get("/requests", requireAuth, async (req, res) => {
  const callerId = req.authenticatedUserId!;

  // Look up admin flag once — used below to decide whether to unfuzz coordinates.
  const [callerRow] = await db
    .select({
      id: usersTable.id,
      is_admin: usersTable.is_admin,
      approval_status: usersTable.approval_status,
      is_suspended: usersTable.is_suspended,
      deletion_status: usersTable.deletion_status,
      trust_score: usersTable.trust_score,
    })
    .from(usersTable)
    .where(eq(usersTable.id, callerId))
    .limit(1);
  const callerIsAdmin = isActiveApprovedAdmin(callerRow);

  const params = GetRequestsQueryParams.safeParse({
    status: req.query.status,
    category: req.query.category,
    lat: parseQueryNumber(req.query.lat),
    lng: parseQueryNumber(req.query.lng),
    radius_miles: parseQueryNumber(req.query.radius_miles),
  });

  if ((req.query.lat === undefined) !== (req.query.lng === undefined)) {
    return res.status(400).json({ error: "lat and lng must be supplied together" });
  }
  if (!params.success) {
    return res.status(400).json({ error: "Invalid request filters", details: params.error.issues });
  }

  const helperIdRaw = req.query.helper_id === undefined ? null : Number(req.query.helper_id);
  const requesterIdRaw = req.query.requester_id === undefined ? null : Number(req.query.requester_id);
  if (helperIdRaw !== null && (!Number.isSafeInteger(helperIdRaw) || helperIdRaw < 1)) {
    return res.status(400).json({ error: "helper_id must be a valid integer" });
  }
  if (requesterIdRaw !== null && (!Number.isSafeInteger(requesterIdRaw) || requesterIdRaw < 1)) {
    return res.status(400).json({ error: "requester_id must be a valid integer" });
  }
  const helperId = helperIdRaw;
  const requesterId = requesterIdRaw;
  const limitParam = req.query.limit === undefined ? 100 : Number(req.query.limit);
  // Reject out-of-range limits explicitly rather than silently clamping, so
  // callers get a clear error instead of truncated results they didn't expect.
  if (!Number.isSafeInteger(limitParam) || limitParam < 1) {
    return res.status(400).json({ error: "limit must be a positive integer" });
  }
  if (limitParam > 100) {
    return res.status(400).json({ error: "maximum limit is 100; use offset for pagination" });
  }
  const offsetParam = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isSafeInteger(offsetParam) || offsetParam < 0 || offsetParam > 10_000) {
    return res.status(400).json({ error: "offset must be an integer between 0 and 10000" });
  }

  // Enforce the "Activity sharing" privacy toggle: the helper profile's
  // Recent Helps reads ?helper_id=<id>&status=completed, and turning the
  // toggle off previously changed nothing. Withheld activity reads as an
  // empty list (the profile section hides itself), same as a helper with
  // no completed helps yet.
  if (await isCompletedActivityHidden({
    helperId,
    callerId,
    callerIsAdmin,
    status: params.data.status,
  })) {
    return res.json([]);
  }

  // Build WHERE conditions in the DB — never load the full table.
  const conditions = [];
  if (params.data.status) {
    conditions.push(eq(requestsTable.status, params.data.status));
  }
  if (params.data.category) {
    conditions.push(eq(requestsTable.category, params.data.category));
  }
  // Discovery of other members' requests is approved-only (see
  // lib/request-read-access): a pending/denied/suspended caller sees only
  // requests they participate in, not every status with names/descriptions.
  const listScope = requestListScope(callerRow, callerIsAdmin);
  if (listScope === "discovery") {
    conditions.push(or(
      eq(requestsTable.moderation_status, "approved"),
      eq(requestsTable.requester_id, callerId),
      eq(requestsTable.helper_id, callerId),
    ));
    // A request whose requester was later denied/suspended/banned or
    // queued for deletion is not discoverable by non-participants:
    // claim/join already re-check requester standing and bar the match,
    // so discovery must not advertise it either. Participants keep
    // their own rows (exit/safety paths); admins skip this scope.
    conditions.push(or(
      eq(requestsTable.requester_id, callerId),
      eq(requestsTable.helper_id, callerId),
      discoverableRequesterCondition(requestsTable.requester_id),
    ));
  } else if (listScope === "participant-only") {
    conditions.push(or(
      eq(requestsTable.requester_id, callerId),
      eq(requestsTable.helper_id, callerId),
    ));
  }
  // Blocked pairs are invisible in discovery (claim/join already barred):
  // neither side sees the other's request name/description/location.
  // Participants keep their own rows; admins keep full oversight.
  if (!callerIsAdmin) {
    conditions.push(blockedRequestDiscoveryExclusion(
      callerId,
      requestsTable.requester_id,
      requestsTable.helper_id,
    ));
  }
  if (helperId !== null) conditions.push(eq(requestsTable.helper_id, helperId));
  if (requesterId !== null) conditions.push(eq(requestsTable.requester_id, requesterId));

  // Bounding-box pre-filter when lat/lng provided (PostGIS not required).
  // Exact haversine filter applied in JS after for accuracy.
  const requestLat = params.data.lat;
  const requestLng = params.data.lng;
  const hasLocation = requestLat != null && requestLng != null;
  if (hasLocation) {
    const radius = params.data.radius_miles ?? 10;
    const candidateRadius = Math.max(0, radius) + 200 / 1609.344;
    const latDelta = candidateRadius / 69;
    const lngDelta = candidateRadius / (69 * Math.max(0.25, Math.cos((requestLat * Math.PI) / 180)));
    conditions.push(sql`${requestsTable.lat} BETWEEN ${requestLat - latDelta} AND ${requestLat + latDelta}`);
    conditions.push(sql`${requestsTable.lng} BETWEEN ${requestLng - lngDelta} AND ${requestLng + lngDelta}`);
  }

  let rows = await db
    .select()
    .from(requestsTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(sql`${requestsTable.created_at} DESC`)
    // Over-fetch spatial candidates before the exact Haversine filter so
    // corner false positives do not silently consume the requested page.
    .limit(hasLocation ? Math.min(1000, (offsetParam + limitParam) * 4) : limitParam)
    .offset(hasLocation ? 0 : offsetParam);

  // Emergency radius membership uses the same fuzzed point as the response,
  // so callers cannot binary-search the exact destination with radius changes.
  if (hasLocation) {
    const radius = params.data.radius_miles ?? 10;
    const viewer = callerRow ?? null;
    rows = rows.filter((requestRow) => {
      const requestLocation = requestRow.urgency === "emergency"
        && !canViewExactEmergencyRequestLocation(requestRow, viewer)
        ? fuzzRequestCoordinates(requestRow.lat, requestRow.lng, requestRow.id, requestRow.urgency)
        : { lat: requestRow.lat, lng: requestRow.lng };
      return distanceMiles(requestLat, requestLng, requestLocation.lat, requestLocation.lng) <= radius;
    });
    rows = rows.slice(offsetParam, offsetParam + limitParam);
  }

  const allUserIds = [...new Set([
    ...rows.map(r => r.requester_id),
    ...rows.map(r => r.helper_id).filter((id): id is number => id != null),
  ])];
  const users = allUserIds.length > 0
    ? await db.select({ id: usersTable.id, name: usersTable.name, avatar_url: usersTable.avatar_url })
        .from(usersTable)
        .where(sql`${usersTable.id} = ANY(ARRAY[${sql.join(allUserIds.map(id => sql`${id}`), sql`, `)}]::int[])`)
    : [];
  const userMap = Object.fromEntries(users.map(u => [u.id, u]));

  // Secured-funding stack: approved sponsor allocations are secured funds
  // standing behind these requests — advertise the total (amount only,
  // never the sponsor's identity) alongside the requester's amount.
  const sponsorFunding = await getApprovedSponsorFundingByRequestIds(rows.map(r => r.id));

  return res.json(rows.map(r => {
    // Only the requester, assigned helper, and admins see exact coordinates.
    // Every other authenticated caller gets the same ~100m jitter regardless
    // of request status — the old "no fuzzing for claimed/completed" logic was
    // the data-exposure gap: anyone could query ?status=completed and harvest
    // real names tied to exact home coordinates.
    const isParticipant =
      r.requester_id === callerId ||
      (r.helper_id != null && r.helper_id === callerId);
    const hasFullAccess = isParticipant || callerIsAdmin;
    // Emergency requests fuzz for non-participants too — urgency is not a
    // reason to hand every signed-in account the exact destination.
    // Emergency destinations are left raw here so the router-level serializer
    // can apply the stricter active-account/eligible-helper policy exactly
    // once. Other requests keep the list's normal participant fuzzing rule.
    const { lat: fLat, lng: fLng } = r.urgency === "emergency" || hasFullAccess
      ? { lat: r.lat, lng: r.lng }
      : fuzzRequestCoordinates(r.lat, r.lng, r.id, r.urgency);
    const extras = {
      requester_name: userMap[r.requester_id]?.name ?? null,
      requester_avatar: userMap[r.requester_id]?.avatar_url ?? null,
      helper_name: r.helper_id ? (userMap[r.helper_id]?.name ?? null) : null,
      helper_avatar: r.helper_id ? (userMap[r.helper_id]?.avatar_url ?? null) : null,
    };
    if (!hasFullAccess) {
      // Allowlist only: the raw row carries hardship notes, Stripe
      // travel-auth ids, operation keys, moderation internals, and
      // pledge repayment state that non-participants must never see.
      return {
        ...toNonParticipantRequest({ ...r, lat: fLat, lng: fLng }, extras),
        sponsor_funded_amount: sponsorFunding.get(r.id) ?? 0,
      };
    }
    // Participants still never get the raw row: the helper must not see
    // the requester's hardship note / pledge state / travel-auth amounts,
    // and neither party needs Stripe ids or operation keys.
    return {
      ...toParticipantRequest(
        { ...r },
        callerIsAdmin ? "admin" : r.requester_id === callerId ? "requester" : "helper",
      ),
      lat: fLat,
      lng: fLng,
      ...extras,
      sponsor_funded_amount: sponsorFunding.get(r.id) ?? 0,
      distance_miles: null,
      estimated_duration_min: null,
    };
  }));
});

// POST /requests — no requireOwnership middleware here because requester_id
// is not a URL param; it is derived from the auth token inside the handler.
// Ownership is enforced at the DB level: requester_id is always set to
// req.authenticatedUserId regardless of what the client sends.
router.post("/requests", requireAuth, requireApproved, requestCreationLimiter, async (req, res) => {
  const parsed = CreateRequestBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  // The generated schema checks types only; enforce value bounds (title
  // length, real coordinates, positive capped amounts) before any side
  // effects so invalid values never reach caps/pool/pay math.
  const fieldError = validateRequestCreateFields(parsed.data);
  if (fieldError) return res.status(400).json({ error: fieldError, code: "invalid_request_fields" });
  // PIF split-brain guard: for pay_it_forward the pool-front amount and the
  // requester's repayment pledge are one fact. The form collects it only as
  // pledge_amount, so normalize once here and use pifAmounts for every
  // downstream PIF decision (reserve gate, insert, wage-floor copy) — a
  // pledge-only PIF request must still pass the funded-reserve gate and
  // front the pledged amount at completion. No-op for other payment types.
  const pifAmounts = resolvePifAmounts(
    parsed.data.payment_type,
    parsed.data.pay_it_forward_amount,
    parsed.data.pledge_amount,
  );
  if (parsed.data.cancellation_policy_version !== CANCELLATION_POLICY_VERSION) {
    return res.status(400).json({
      error: "Review and accept the current cancellation and refund terms before posting.",
      code: "cancellation_policy_acceptance_required",
      current_version: CANCELLATION_POLICY_VERSION,
    });
  }
  const travelAuthorizationRequired = parsed.data.travel_authorization_required === true;
  if (travelAuthorizationRequired && (
    parsed.data.payment_type !== "immediate" ||
    (parsed.data.pay_it_forward_amount ?? 0) <= 0 ||
    parsed.data.urgency === "emergency" ||
    (req.body as Record<string, unknown>).business_id != null
  )) {
    return res.status(400).json({
      error: "A separate cancellation authorization requires a non-emergency Pay Now request with a positive amount.",
      code: "invalid_cancellation_authorization",
    });
  }
  const clientRequestId = String(req.header("Idempotency-Key") ?? "").trim();
  if (clientRequestId.length > 128) {
    return res.status(400).json({ error: "Idempotency-Key must be 128 characters or fewer." });
  }
  // Resolve a timed-out/replayed create before any side effects (notifications,
  // moderation, or pool work). The unique index is the final race-safe guard.
  if (clientRequestId) {
    const [existing] = await db
      .select()
      .from(requestsTable)
      .where(and(
        eq(requestsTable.requester_id, req.authenticatedUserId!),
        eq(requestsTable.client_request_id, clientRequestId),
      ))
      .limit(1);
    if (existing) return res.status(200).json(toParticipantRequest({ ...existing }, "requester"));
  }

  // Sensitive categories (childcare, senior_care, medical) involve vulnerable
  // people. The requester must explicitly acknowledge that Niakofa is not a
  // licensed childcare, homecare, or medical provider before posting one.
  if (isSensitiveCategory(parsed.data.category) && (parsed.data as { sensitive_acknowledged?: boolean }).sensitive_acknowledged !== true) {
    return res.status(400).json({
      error:
        "This category involves care for vulnerable people. Please confirm you understand that " +
        "Niakofa is a community mutual-aid network — not a licensed childcare, homecare, or medical provider — " +
        "and that you are responsible for vetting the helper before they begin.",
      requires_sensitive_acknowledgment: true,
    });
  }

  // ── ToS waiver server-side gate ───────────────────────────────────────────
  // The liability waiver modal (WaiverModal.tsx) is shown in the frontend for
  // every SENSITIVE_CATEGORIES entry. That is a UX nicety — not a real
  // control. Anyone hitting the API directly (Postman, a modified client, a
  // script) can skip the modal entirely. This is the real gate: we check the
  // DB to confirm the user's tos_waiver_accepted_at is set before allowing
  // the request to be created. This mirrors exactly how
  // sensitive_acknowledged works for the care categories above.
  //
  // Use isSensitiveCategory (shared @workspace/trust-tiers) rather than a
  // local list: a hardcoded copy drifted and omitted pet_care + tutoring,
  // letting API-direct posts in those categories skip the waiver entirely.
  //
  // Note: we use req.authenticatedUserId (not parsed.data.requester_id) so a
  // caller cannot spoof a different user's acceptance record.
  // CURRENT_TOS_VERSION lives in lib/tos-waiver (keep in sync with
  // WaiverModal.tsx). When the ToS is updated, bump both strings — old
  // acceptances are then treated as stale and the gate forces re-acceptance.
  if (isSensitiveCategory(parsed.data.category)) {
    const authenticatedUserId = req.authenticatedUserId!;
    const [requesterRow] = await db
      .select({
        tos_waiver_accepted_at: usersTable.tos_waiver_accepted_at,
        tos_waiver_version: usersTable.tos_waiver_version,
      })
      .from(usersTable)
      .where(eq(usersTable.id, authenticatedUserId))
      .limit(1);
    if (!requesterRow || !requesterRow.tos_waiver_accepted_at) {
      return res.status(400).json({
        error:
          "You must accept the community liability waiver before posting a request in this category. " +
          "Please complete the waiver in the app before submitting.",
        requires_tos_waiver: true,
        category: parsed.data.category,
      });
    }
    // Version gate: if the user accepted an older version, block until they
    // re-accept the current one. The frontend should detect requires_tos_waiver
    // and surface the modal again.
    if (requesterRow.tos_waiver_version !== CURRENT_TOS_VERSION) {
      return res.status(400).json({
        error:
          "The community liability waiver has been updated. " +
          "Please review and accept the current version before continuing.",
        requires_tos_waiver: true,
        tos_version_outdated: true,
        current_version: CURRENT_TOS_VERSION,
        accepted_version: requesterRow.tos_waiver_version ?? null,
        category: parsed.data.category,
      });
    }
  }

  // ── Business account guardrail ─────────────────────────────────────────────
  // The document is explicit: "the actual guardrail goes in the request-creation
  // route, not the frontend." Client-side hiding of pay_it_forward is a UX
  // nicety, not the real control. This is the real control.
  //
  // If business_id is present:
  //  1. Feature flag must be on (businesses_enabled in system_settings)
  //  2. Business must be admin-approved
  //  3. Requester must be an active member of that business
  //  4. payment_type: pay_it_forward is rejected — businesses pay directly
  //  5. Staff posts are held in pending_owner_approval until the owner approves
  const businessId = (parsed.data as Record<string, unknown>).business_id as number | null | undefined;
  let requestStatus: "open" | "pending_owner_approval" | "pending_payment" = "open";
  if (businessId != null) {
    const [flagRow] = await db
      .select({ value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, "businesses_enabled"))
      .limit(1);
    if (!flagRow || flagRow.value !== "true") {
      return res.status(403).json({
        error: "Business accounts are not enabled yet. Contact support to enable this feature.",
        code: "businesses_not_enabled",
      });
    }

    const [business] = await db
      .select({ approval_status: businessesTable.approval_status, display_name: businessesTable.display_name })
      .from(businessesTable)
      .where(eq(businessesTable.id, businessId))
      .limit(1);
    if (!business) {
      return res.status(404).json({ error: "Business not found.", code: "business_not_found" });
    }
    if (business.approval_status !== "approved") {
      return res.status(403).json({
        error: `"${business.display_name}" is still pending admin approval. You cannot post requests for it yet.`,
        code: "business_not_approved",
        approval_status: business.approval_status,
      });
    }

    // Use req.authenticatedUserId (not parsed.data.requester_id) so a caller
    // cannot spoof a different user's membership to bypass the cap check.
    const authenticatedRequesterId = req.authenticatedUserId!;
    const [membership] = await db
      .select({ role: businessMembersTable.role, spending_cap_cents: businessMembersTable.spending_cap_cents })
      .from(businessMembersTable)
      .where(and(
        eq(businessMembersTable.business_id, businessId),
        eq(businessMembersTable.user_id, authenticatedRequesterId),
        eq(businessMembersTable.status, "active"),
      ))
      .limit(1);
    if (!membership) {
      return res.status(403).json({
        error: "You are not an active member of this business.",
        code: "not_business_member",
      });
    }

    if (parsed.data.payment_type === "pay_it_forward") {
      return res.status(400).json({
        error: "Business requests cannot use pay-it-forward. Please choose immediate payment or goodwill.",
        code: "business_pif_blocked",
      });
    }

    // Per-staff spending cap enforcement: paid business requests (immediate) count
    // against the AUTHENTICATED staff member's cap. Goodwill posts cost $0 and
    // are always allowed. Using authenticatedRequesterId (not parsed body) prevents
    // a caller from spoofing a different user's ID to bypass their own cap.
    const isPaid = parsed.data.payment_type === "immediate";
    const newAmountCents = isPaid && parsed.data.pay_it_forward_amount
      ? Math.round(parsed.data.pay_it_forward_amount * 100)
      : 0;
    if (isPaid && membership.spending_cap_cents !== null && membership.spending_cap_cents !== undefined) {
      // SQL returns sum in dollars; multiply by 100 to convert to cents.
      const [spent] = await db
        .select({ total_cents: sql<number>`COALESCE(SUM(${requestsTable.pay_it_forward_amount}), 0) * 100` })
        .from(requestsTable)
        .where(
          and(
            eq(requestsTable.business_id, businessId),
            eq(requestsTable.requester_id, authenticatedRequesterId),
            eq(requestsTable.payment_type, "immediate"),
            inArray(requestsTable.status, ["open", "claimed", "en_route", "arrived", "completed", "pending_owner_approval", "pending_payment"]),
          )
        );
      const currentSpentCents = Math.round(spent?.total_cents ?? 0);
      if (currentSpentCents + newAmountCents > membership.spending_cap_cents) {
        return res.status(403).json({
          error: "This request would exceed your business spending cap. Contact the business owner to request a higher limit.",
          code: "business_spending_cap_exceeded",
          spent_cents: currentSpentCents,
          cap_cents: membership.spending_cap_cents,
        });
      }
    }

    // Owner posts go live immediately; staff posts require owner approval first.
    requestStatus = membership.role === "owner" ? "open" : "pending_owner_approval";
  }

  // Pay Now hold (approved hybrid model): a personal immediate-pay request
  // with an amount due stays pending_payment — not broadcast, pushed, listed
  // (browse/map filter status=open), or claimable (claim requires open) —
  // until the Stripe webhook confirms payment and flips it to open.
  // Emergency urgency is exempt so life-safety help is never delayed by
  // checkout; business staff posts keep pending_owner_approval here and get
  // the same pending_payment hold when the owner approves (businesses.ts).
  if (
    requestStatus === "open" &&
    resolveRequestPaymentType(parsed.data.payment_type) === "immediate" &&
    (parsed.data.pay_it_forward_amount ?? 0) > 0 &&
    parsed.data.urgency !== "emergency"
  ) {
    requestStatus = "pending_payment";
  }

  // Max 5 active requests per user (open / claimed / en_route / arrived)
  // Use req.authenticatedUserId — not parsed.data.requester_id — so a caller
  // cannot spoof a different user's ID to bypass their own cap.
  const [activeCount] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(requestsTable)
    .where(
      and(
        eq(requestsTable.requester_id, req.authenticatedUserId!),
        inArray(requestsTable.status, ["open", "claimed", "en_route", "arrived", "pending_payment"])
      )
    );
  if ((activeCount?.count ?? 0) >= 5) {
    return res.status(429).json({
      error:
        "You have 5 active requests already. " +
        "Please wait for one to complete before creating another — this keeps the map accurate for everyone.",
    });
  }

  // ── PIF one outstanding front per requester (waterfall, adopted 2026-12-30) ──
  // The pool fronts one PIF request per neighbor at a time: while a
  // previous front is still in flight or its pledge is unpaid, a second
  // PIF front waits. This is stricter than the soft cap below (which
  // stays as a backstop for completed-unpaid counts); Pay Now and
  // Goodwill are always available as the path back, and a $0 PIF post
  // carries no front so it is never blocked here.
  if (
    parsed.data.payment_type === "pay_it_forward" &&
    (pifAmounts.pay_it_forward_amount ?? 0) > 0
  ) {
    const pifRows = await db
      .select({
        id: requestsTable.id,
        status: requestsTable.status,
        pledge_status: requestsTable.pledge_status,
        pay_it_forward_amount: requestsTable.pay_it_forward_amount,
        pledge_amount: requestsTable.pledge_amount,
        pledge_paid: requestsTable.pledge_paid,
      })
      .from(requestsTable)
      .where(
        and(
          eq(requestsTable.requester_id, req.authenticatedUserId!),
          eq(requestsTable.payment_type, "pay_it_forward"),
          or(
            inArray(requestsTable.status, [...PIF_IN_FLIGHT_STATUSES]),
            eq(requestsTable.status, "completed"),
          ),
        )
      );
    const outstandingFront = findOutstandingPifFront(pifRows);
    if (outstandingFront) {
      return res.status(403).json({
        error:
          "You already have a Pay It Forward front outstanding — the Community Pool fronts one request at a time per neighbor. " +
          "Once that request is repaid or resolved (or cancelled, if it hasn't been helped yet), you can post another Pay It Forward request. " +
          "You can still post this as Pay Now or Goodwill now.",
        code: "pif_outstanding_front",
        outstanding_request_id: outstandingFront.id,
      });
    }
  }

  // ── PIF weekly pool-draw cap (waterfall, adopted 2026-12-30) ────────────
  // The per-request cap limits extraction per job and the one-outstanding
  // rule above limits concurrency, but neither stops repeat small-job
  // draining by a requester who completes and repays quickly. The weekly
  // cap bounds the total fronted for one requester over a rolling 7 days
  // at $90 (3 × the $30 per-request cap — a derived figure, flagged to
  // DeAndre). Cancelled requests never drew on the pool and don't count;
  // a $0 PIF post carries no front and is never blocked here.
  if (
    parsed.data.payment_type === "pay_it_forward" &&
    (pifAmounts.pay_it_forward_amount ?? 0) > 0
  ) {
    const windowStart = new Date(Date.now() - PIF_WEEKLY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const weeklyRows = await db
      .select({
        status: requestsTable.status,
        pay_it_forward_amount: requestsTable.pay_it_forward_amount,
        pledge_amount: requestsTable.pledge_amount,
        created_at: requestsTable.created_at,
      })
      .from(requestsTable)
      .where(
        and(
          eq(requestsTable.requester_id, req.authenticatedUserId!),
          eq(requestsTable.payment_type, "pay_it_forward"),
          sql`${requestsTable.created_at} >= ${windowStart}`,
        )
      );
    const weeklyVerdict = evaluatePifWeeklyCap({
      front: pifAmounts.pay_it_forward_amount!,
      frontedInWindow: sumPifFrontsInWindow(weeklyRows, new Date()),
    });
    if (!weeklyVerdict.allowed) {
      return res.status(403).json({
        error:
          `The Community Pool has fronted $${weeklyVerdict.fronted_in_window.toFixed(2)} for your Pay It Forward requests in the last ${PIF_WEEKLY_WINDOW_DAYS} days — ` +
          `the weekly limit is $${weeklyVerdict.weekly_cap.toFixed(2)} per neighbor, so the reserve can keep helping everyone. ` +
          "Once some of that week rolls off you can post another Pay It Forward request. " +
          "You can still post this as Pay Now or Goodwill now.",
        code: "pif_weekly_cap_exceeded",
        fronted_in_window: weeklyVerdict.fronted_in_window,
        weekly_cap: weeklyVerdict.weekly_cap,
        window_days: PIF_WEEKLY_WINDOW_DAYS,
      });
    }
  }

  // ── PIF outstanding pledge soft cap ───────────────────────────────────────
  // A gentle signal — not a hard block — for users who repeatedly get help
  // without ever paying forward. "Defaulted" is an internal risk signal and
  // trust-score ding; it does NOT hard-block new requests. That would
  // contradict the opt-in model: Pay It Forward is optional at request creation.
  // Once a positive pledge is made, the existing two-year lifecycle and
  // trust-score rules still apply.
  //
  // Soft cap: max 5 unpaid pledges (active OR defaulted) before a new PIF is
  // gently declined with a clear path back (pay any amount to restore).
  // Counting defaulted pledges means serial non-payers still get a ceiling,
  // but a single defaulted pledge no longer kills the account immediately.
  //
  // Admin can restore pledge_status via PATCH /admin/requests/:id/pledge-status.
  if (parsed.data.payment_type === "pay_it_forward") {
    // Soft cap: max 5 unpaid pledges (active + defaulted combined)
    const [unpaidPif] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(requestsTable)
      .where(
        and(
          eq(requestsTable.requester_id, req.authenticatedUserId!),
          eq(requestsTable.payment_type, "pay_it_forward"),
          eq(requestsTable.status, "completed"),
          sql`${requestsTable.pledge_status} IN ('active', 'defaulted')`,
          sql`${requestsTable.pledge_amount} > 0`,
          sql`COALESCE(${requestsTable.pledge_paid}, 0) = 0`,
        )
      );
    const unpaidCount = unpaidPif?.count ?? 0;
    if (unpaidCount >= 5) {
      return res.status(403).json({
        error:
          `You have ${unpaidCount} completed pay-it-forward requests with no repayment yet. ` +
          "When you're back on your feet, even a small contribution keeps the cycle going for the next neighbor. " +
          "Pay any amount in your wallet to restore your posting ability.",
        code: "pif_pledge_cap_exceeded",
        unpaid_pif_count: unpaidCount,
      });
    }
  }

  // ── PIF funded reserve before dispatch (approved hybrid model) ───────────
  // The pool fronts the pledge at completion, so a pay-it-forward request is
  // only dispatched when the unrestricted pool balance — minus pledges
  // already committed to in-flight PIF requests — can actually front it.
  // Otherwise helpers would complete work with no funded payment behind the
  // promised amount. Emergency urgency is exempt (life-safety never waits
  // on funding, same as the Pay Now hold); a disabled pool keeps the legacy
  // requester-repays-helper-later path.
  const needsPifReserve =
    parsed.data.payment_type === "pay_it_forward" &&
    (pifAmounts.pay_it_forward_amount ?? 0) > 0 &&
    parsed.data.urgency !== "emergency" &&
    (await isPoolEnabled());

  // ── PIF health-band throttle (waterfall, adopted 2026-12-30) ────────────
  // New fronts shrink as the pool weakens: healthy band keeps the $30
  // per-request cap, low band halves it to $15, and while the pool is
  // critical no new self-serve front is posted (critical-band fronts are
  // steward-approved only, and no steward path exists yet). Same
  // conditions as the funded-reserve gate below — emergencies exempt,
  // $0 PIF / Pay Now / Goodwill untouched. A health-lookup failure never
  // blocks a post on its own: the funded-reserve gate under its lock is
  // still the hard solvency check, so the throttle fails open and logs.
  if (needsPifReserve) {
    try {
      const [throttleBalance, reservePolicy, hourlyRate] = await Promise.all([
        getPoolBalance(),
        getPoolReservePolicy(),
        getHourlyMinimumRate(),
      ]);
      const throttle = evaluatePifFrontThrottle({
        front: pifAmounts.pay_it_forward_amount!,
        balance: throttleBalance,
        requiredReserve: pifRequiredReserveDollars({
          helpersCovered: reservePolicy.helpersCovered,
          guaranteedHours: reservePolicy.guaranteedHours,
          safetyMultiplier: reservePolicy.safetyMultiplier,
          hourlyRate,
        }),
      });
      if (!throttle.allowed) {
        return res.status(403).json({
          error:
            throttle.band === "critical"
              ? "The Community Pool's health is critical right now, so new Pay It Forward fronts are paused until the pool recovers — " +
                "fronts protect helper pay, and the pool won't promise money it may not have. " +
                "You can still post this as Pay Now or Goodwill now."
              : `The Community Pool's health is low right now, so new Pay It Forward fronts are capped at $${throttle.cap.toFixed(2)} until the pool recovers. ` +
                "Lower the amount, or post this as Pay Now or Goodwill now.",
          code: "pif_pool_health_throttle",
          pool_health_band: throttle.band,
          pool_health_pct: throttle.pool_health_pct,
          front_cap: throttle.cap,
        });
      }
    } catch (err) {
      logger.warn({ err }, "PIF health-band throttle lookup failed — continuing to the funded-reserve gate");
    }
  }

  // ── Content moderation ─────────────────────────────────────────────────────
  // Emergency requests bypass screening entirely — life safety cannot wait for
  // an admin queue. All other requests get the heuristic filter applied to the
  // combined title + description. Soft "pending" (spam/caps) still goes live
  // flagged; severe matches (illegal/blocked) are held from helpers until an
  // admin approves them.
  // Server-side bounds validation for estimated_hours.
  // A malicious caller submitting a huge value (e.g. 10000 hours) would
  // inflate the guaranteed minimum calculation and create unbounded payout
  // obligations in the Community Pool queue. Clamp hard server-side, never
  // trust the client value alone.
  const rawEstimatedHours = (req.body as Record<string, unknown>).estimated_hours;
  let estimatedHours: number | null = null;
  if (typeof rawEstimatedHours === "number" && Number.isFinite(rawEstimatedHours)) {
    if (rawEstimatedHours < 0.5 || rawEstimatedHours > 24) {
      return res.status(400).json({
        error: "estimated_hours must be between 0.5 and 24.",
        code: "invalid_estimated_hours",
      });
    }
    estimatedHours = Math.round(rawEstimatedHours * 10) / 10; // round to 1 decimal
  }

  const modResult = moderateRequestText(parsed.data.title, parsed.data.description ?? "");
  if (modResult.blocked) {
    await recordContentModerationEvent({
      contentType: "request",
      actorUserId: req.authenticatedUserId!,
      decision: "blocked",
      reason: modResult.reason,
    });
    return res.status(422).json({ error: "This request cannot be accepted.", moderation_status: "blocked" });
  }
  const storedModeration = moderationStorage(modResult);
  const modStatus = storedModeration.moderation_status;
  const modReason = storedModeration.moderation_reason;
  if (modResult.decision !== "live") {
    logger.warn(
      { requester_id: req.authenticatedUserId, decision: modResult.decision, reason: modReason },
      "help request moderation decision recorded",
    );
  }

  // Floor lock (payment redesign item 1, migration 0211): compute the
  // category+duration compensation floor NOW, at posting, and store it on
  // the row. The locked value is a record of what the task was worth at
  // posting — completion pays only secured funds and never tops up
  // against it — so a later admin change to the pool floor settings
  // cannot move it.
  const lockedCompensationFloor = await getGuaranteedMinimum(estimatedHours, parsed.data.category ?? "other");

  const insertRequest = (executor: Pick<typeof db, "insert">) => executor.insert(requestsTable).values({
    title: stripTags(parsed.data.title),
    description: parsed.data.description != null ? stripTags(parsed.data.description) : null,
    category: parsed.data.category ?? "other",
    urgency: parsed.data.urgency ?? "medium",
    payment_type: resolveRequestPaymentType(parsed.data.payment_type),
    status: requestStatus,
    // Always derive requester_id from the auth token — never from the body.
    // This prevents a caller from creating requests attributed to other users.
    requester_id: req.authenticatedUserId!,
    lat: parsed.data.lat,
    lng: parsed.data.lng,
    neighborhood: parsed.data.neighborhood ?? null,
    pay_it_forward_amount: pifAmounts.pay_it_forward_amount,
    pledge_amount: pifAmounts.pledge_amount,
    business_id: businessId ?? null,
    moderation_status: modStatus,
    moderation_reason: modReason,
    estimated_hours: estimatedHours,
    compensation_floor_amount: lockedCompensationFloor,
    client_request_id: clientRequestId || null,
    cancellation_policy_version: CANCELLATION_POLICY_VERSION,
    cancellation_policy_accepted_at: new Date(),
    travel_authorization_required: travelAuthorizationRequired,
    travel_authorization_status: travelAuthorizationRequired ? "pending" : "not_required",
    travel_authorization_max_cents: 0,
  }).returning();

  // PIF funded reserve: check and insert under one lock so concurrent posts
  // cannot both commit the same pool balance.
  const inserted = !needsPifReserve
    ? { rows: await insertRequest(db) }
    : await withPifReserveLock(async (tx) => {
        const [outstanding] = await db
          .select({
            total: sql<number>`COALESCE(SUM(${requestsTable.pay_it_forward_amount}), 0)::float8`,
            allowance: sql<number>`COALESCE(SUM(GREATEST(
              LEAST(COALESCE(${requestsTable.pay_it_forward_amount}, 0) * 0.1, 10),
              LEAST(COALESCE(${requestsTable.pay_it_forward_amount}, 0) * 0.25, 15)
            )), 0)::float8`,
          })
          .from(requestsTable)
          .where(
            and(
              eq(requestsTable.payment_type, "pay_it_forward"),
              inArray(requestsTable.status, ["open", "claimed", "en_route", "arrived"]),
            )
          );
        const reserve = checkPifReserve({
          pledge: pifAmounts.pay_it_forward_amount!,
          unrestrictedBalance: await getUnrestrictedPoolBalance(),
          outstandingPledges: outstanding?.total ?? 0,
          outstandingAllowances: outstanding?.allowance ?? 0,
        });
        return reserve.funded ? { rows: await insertRequest(tx) } : { rows: null, available: reserve.available };
      });
  if (!inserted.rows) {
    return res.status(402).json({
      error:
        `The Community Pool can currently fund up to $${inserted.available!.toFixed(2)} for a new ` +
        "pay-it-forward request, so this amount isn't backed yet. Lower the amount, choose " +
        "Pay Now, or post it as Goodwill — helpers are only dispatched when their pay is funded.",
      code: "pif_pool_insufficient",
      pool_available: inserted.available,
    });
  }
  const [request] = inserted.rows;
  await recordContentModerationEvent({
    contentType: "request",
    contentId: request.id,
    actorUserId: req.authenticatedUserId!,
    decision: modResult.decision,
    reason: modReason,
  });

  // No pool-subsidy notice is attached to the created request: the
  // guaranteed-minimum top-up was retired (secured-funding stacking,
  // payment redesign item 1), so the pool does not top a helper's pay up
  // to the floor at completion. The locked compensation_floor_amount on
  // the row is the only floor fact a client needs.
  const enriched = {
    ...request,
    requester_name: null,
    requester_avatar: null,
    helper_name: null,
    distance_miles: null,
    estimated_duration_min: null,
  };
  if (request.status === "pending_payment" || isHeldRequestModeration(request)) {
    // Held until payment confirms (webhook broadcasts on flip to open) or,
    // for severe moderation matches, until an admin approves — neither is
    // broadcast or pushed to helpers now.
    return res.status(201).json(toParticipantRequest(enriched, "requester"));
  }
  broadcastRequestEvent("REQUEST_CREATED", "new_request", enriched);

  // Push notifications — geolocation-targeted when request has coordinates
  if (request.urgency === "emergency" || request.urgency === "high") {
    const isEmergency = request.urgency === "emergency";
    const payload: PushPayload = {
      title: isEmergency ? "🚨 EMERGENCY — Help Needed Now!" : "🔴 Urgent Request Nearby",
      body: request.title,
      urgency: request.urgency,
      requestId: request.id,
      notifType: isEmergency ? "emergency" : "nearby_requests",
    };
    // Notify helpers within 15 miles of the request; fall back to all helpers if no nearby ones found
    sendPushToNearbyHelpers(request.lat, request.lng, 15, payload).catch((err) => {
      logger.warn({ err, requestId: request.id }, "push: nearby urgent/emergency delivery failed — falling back to broadcast");
      sendPushToAllHelpers(payload).catch((err2) => {
        logger.warn({ err: err2, requestId: request.id }, "push: broadcast fallback also failed — no push sent");
      });
    });
  } else {
    // For medium/low urgency, notify helpers within 5 miles
    sendPushToNearbyHelpers(request.lat, request.lng, 5, {
      title: "💙 Help Request Near You",
      body: request.title,
      urgency: request.urgency,
      requestId: request.id,
      notifType: "nearby_requests" as const,
    }).catch((err) => {
      logger.warn({ err, requestId: request.id }, "push: nearby normal delivery failed — helpers won't get push alert, request still created");
    });
  }

  return res.status(201).json(toParticipantRequest(enriched, "requester"));
});

// GET /requests/:id
// Emergency full-precision lat/lng is only returned to:
//   • the requester (their own request)
//   • an active admin (moderation / oversight)
//   • an approved, active helper matched to a claimed/en_route/arrived request
// All other authenticated users get fuzzed coordinates (~100 m jitter),
// the same privacy protection applied to /requests/nearby.
router.get("/requests/:id", requireAuth, async (req, res) => {
  const parsed = GetRequestParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!parsed.success) return res.status(400).json({ error: "Invalid id" });

  const authenticatedUserId = req.authenticatedUserId!;

  const [request] = await db.select().from(requestsTable).where(eq(requestsTable.id, parsed.data.id)).limit(1);
  if (!request) return res.status(404).json({ error: "Not found" });

  // Determine access level in one DB round-trip alongside requester lookup
  const [requester, authUser] = await Promise.all([
    db.select({ id: usersTable.id, name: usersTable.name, avatar_url: usersTable.avatar_url })
      .from(usersTable).where(eq(usersTable.id, request.requester_id)).limit(1).then(r => r[0] ?? null),
    db.select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status })
      .from(usersTable).where(eq(usersTable.id, authenticatedUserId)).limit(1).then(r => r[0] ?? null),
  ]);

  const isRequester      = request.requester_id === authenticatedUserId;
  const isAssignedHelper = request.helper_id === authenticatedUserId;
  const isAdmin          = isActiveApprovedAdmin(authUser);
  const hasFullAccess    = isRequester || isAssignedHelper || isAdmin;
  if (isHeldRequestModeration(request) && !hasFullAccess) {
    return res.status(404).json({ error: "Not found" });
  }
  // Non-participant detail reads are approved-only, matching the list
  // scope; participants keep access whatever their standing.
  if (!canReadRequestDetail({
    caller: authUser,
    isParticipant: isRequester || isAssignedHelper,
    isAdmin,
  })) {
    return res.status(404).json({ error: "Not found" });
  }
  // Blocked pairs get the same 404 as a missing request: detail exposes
  // name/avatar/description/fuzzed location, and claim/join are barred.
  // Participants and admins keep access.
  if (!hasFullAccess && (
    await isBlockedBetween(authenticatedUserId, request.requester_id)
    || (request.helper_id != null && await isBlockedBetween(authenticatedUserId, request.helper_id))
  )) {
    return res.status(404).json({ error: "Not found" });
  }
  // Same 404 when the requester is no longer in good standing: the
  // request is undiscoverable (list/nearby filter it) and claim/join
  // already bar the match, so a direct link must not expose it either.
  // Participants and admins keep access. Fail closed on lookup error
  // (requesterStandingAllowsMatch returns false).
  if (!hasFullAccess && !(await requesterStandingAllowsMatch(request.requester_id))) {
    return res.status(404).json({ error: "Not found" });
  }

  // Fuzz coordinates for users who have no operational need for full
  // precision — emergency included. Deterministic fuzz (same point every
  // read) so repeated reads cannot be averaged back to the exact address.
  const { lat, lng } = hasFullAccess
    ? { lat: request.lat, lng: request.lng }
    : fuzzRequestCoordinates(request.lat, request.lng, request.id, request.urgency);

  let helperName = null;
  if (request.helper_id) {
    const [helper] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, request.helper_id)).limit(1);
    helperName = helper?.name ?? null;
  }

  const extras = {
    requester_name: requester?.name ?? null,
    requester_avatar: requester?.avatar_url ?? null,
    helper_name: helperName,
  };
  // Secured-funding stack: advertise approved sponsor funding (amount
  // only) standing behind this request, same as the list read.
  const sponsorFunding = await getApprovedSponsorFundingByRequestIds([request.id]);
  const sponsorFundedAmount = sponsorFunding.get(request.id) ?? 0;
  if (!hasFullAccess) {
    // Allowlist only — see toNonParticipantRequest. The raw row must
    // never reach a non-participant, whatever the urgency.
    return res.json({
      ...toNonParticipantRequest({ ...request, lat, lng }, extras),
      sponsor_funded_amount: sponsorFundedAmount,
    });
  }
  return res.json({
    ...toParticipantRequest(
      { ...request },
      isAdmin ? "admin" : isRequester ? "requester" : "helper",
    ),
    lat,
    lng,
    ...extras,
    sponsor_funded_amount: sponsorFundedAmount,
    distance_miles: null,
    estimated_duration_min: null,
  });
});

router.patch("/requests/:id", requireAuth, requireApproved, async (req, res) => {
  const authenticatedUserId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id));
  const [request] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.requester_id !== authenticatedUserId) {
    return res.status(403).json({ error: "Forbidden: You can only update your own requests" });
  }
  const pParsed = UpdateRequestParams.safeParse({ id: parseInt(String(req.params.id)) });
  const bParsed = UpdateRequestBody.safeParse(req.body);
  if (!pParsed.success || !bParsed.success) return res.status(400).json({ error: "Invalid" });
  const updates: Record<string, unknown> = {};
  // status is intentionally NOT settable here — it must go through the
  // dedicated state-transition endpoints (claim, en-route, arrived, complete,
  // cancel) which enforce atomic guards and side effects. Allowing a raw
  // status update here would bypass all state-machine checks.
  if (bParsed.data.description !== undefined) {
    // Generated schema checks type only — mirror the create-side bound.
    if (bParsed.data.description != null && bParsed.data.description.length > 5_000) {
      return res.status(400).json({ error: "Description is too long — please use 5,000 characters or fewer." });
    }
    updates.description = bParsed.data.description != null ? stripTags(bParsed.data.description) : null;
  }
  if (bParsed.data.urgency !== undefined) updates.urgency = bParsed.data.urgency;
  // Every request uses the same server-side moderation policy, including
  // emergency requests. A user edit cannot clear an existing hold.
  let moderationEvent: { decision: "blocked" | "held" | "live_flagged" | "live"; reason: string | null } | null = null;
  if (bParsed.data.description !== undefined) {
    const mod = moderateRequestText(request.title, (updates.description as string | null) ?? "");
    if (mod.blocked) {
      await recordContentModerationEvent({
        contentType: "request",
        contentId: request.id,
        actorUserId: req.authenticatedUserId!,
        decision: "blocked",
        reason: mod.reason,
      });
      return res.status(422).json({ error: "This edit cannot be accepted.", moderation_status: "blocked" });
    }
    const stored = moderationStorage(mod);
    if (!isHeldRequestModeration(request) || stored.moderation_status === "held") {
      updates.moderation_status = stored.moderation_status;
      updates.moderation_reason = stored.moderation_reason;
      moderationEvent = { decision: mod.decision, reason: stored.moderation_reason };
    } else {
      moderationEvent = { decision: "held", reason: request.moderation_reason ?? "existing_review_required" };
    }
  }
  if (Object.keys(updates).length === 0) {
    // Nothing settable was sent (e.g. status-only body, ignored above).
    // Drizzle .set({}) throws; return the current row unchanged instead.
    return res.json({ ...toParticipantRequest({ ...request }, "requester"), requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null });
  }
  const [updatedRequest] = await db.update(requestsTable).set(updates).where(eq(requestsTable.id, pParsed.data.id)).returning();
  if (!updatedRequest) return res.status(404).json({ error: "Not found" });
  if (moderationEvent) {
    await recordContentModerationEvent({
      contentType: "request",
      contentId: updatedRequest.id,
      actorUserId: req.authenticatedUserId!,
      decision: moderationEvent.decision,
      reason: moderationEvent.reason,
    });
  }
  const enriched = { ...updatedRequest, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null };
  if (!isHeldRequestModeration(updatedRequest)) {
    broadcast({ type: "request_updated", payload: enriched });
  }
  return res.json(toParticipantRequest(enriched, "requester"));
});

// helper_id is intentionally NOT taken from the request body — it's the
// authenticated caller's own ID, derived server-side from the verified
// token. The body field still exists in the API contract (frontend may
// send it) but the server never trusts a client-asserted identity for an
// action this consequential. requireOwnership("helper_id") used to guard
// against exactly this, by checking body.helper_id === authenticatedUserId
// — safe, but a roundabout way to express "act as yourself."
router.post("/requests/:id/claim", requireAuth, requireApproved, requestClaimLimiter, async (req, res) => {
  const helperId = req.authenticatedUserId!;
  const pParsed = ClaimRequestParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!pParsed.success) return res.status(400).json({ error: "Invalid" });

  // Enforce max_travel_miles as a hard server-side block at claim time.
  // Emergency requests bypass this check by design (consistent with the
  // rest of the urgency-based bypass pattern used elsewhere in this file).
  const [existingFull] = await db
    .select({ lat: requestsTable.lat, lng: requestsTable.lng, urgency: requestsTable.urgency, category: requestsTable.category, requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id, status: requestsTable.status, hub_id: requestsTable.hub_id, moderation_status: requestsTable.moderation_status, moderation_reason: requestsTable.moderation_reason, payment_type: requestsTable.payment_type, pay_it_forward_amount: requestsTable.pay_it_forward_amount })
    .from(requestsTable)
    .where(eq(requestsTable.id, pParsed.data.id))
    .limit(1);

  if (existingFull && isHeldRequestModeration(existingFull)) {
    return res.status(409).json({ error: "This request is not available." });
  }
  // A requester cannot claim their own request as a helper.
  if (existingFull && existingFull.requester_id === helperId) {
    return res.status(403).json({ error: "You cannot claim your own request." });
  }
  // A timed-out client may replay a claim after the first request committed.
  // Returning the committed row is safe and keeps a successful operation from
  // appearing as a failure to the helper.
  if (existingFull?.status === "claimed" && existingFull.helper_id === helperId) {
    const [claimed] = await db.select().from(requestsTable).where(eq(requestsTable.id, pParsed.data.id)).limit(1);
    return res.json({ ...toParticipantRequest({ ...claimed }, "helper"), requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null });
  }

  // A block between requester and helper (either direction) bars matching:
  // claiming grants participant contact and matched location access, which
  // is exactly what blocking is meant to prevent. Generic error so the
  // response does not confirm who blocked whom.
  if (existingFull && await isBlockedBetween(helperId, existingFull.requester_id)) {
    return res.status(403).json({ error: "This request is not available." });
  }

  if (existingFull && !(await requesterStandingAllowsMatch(existingFull.requester_id))) {
    return res.status(403).json({ error: "This request is not available." });
  }

  // Community Pool payouts are scoped by community_id or hub_id at
  // completion time. Decision logic lives in resolveHelperClaimScope() so
  // it's unit-tested without mounting this entire router -- see
  // community-pool-claim-scope.test.ts.
  let resolvedCommunityId: number | null = null;
  if (existingFull && (await isPoolEnabled())) {
    const [claimer] = await db
      .select({ community_id: usersTable.community_id, lat: usersTable.lat, lng: usersTable.lng })
      .from(usersTable)
      .where(eq(usersTable.id, helperId))
      .limit(1);
    const scopeDecision = await resolveHelperClaimScope({
      requestHubId: existingFull.hub_id,
      claimerCommunityId: claimer?.community_id ?? null,
      claimerLat: claimer?.lat ?? null,
      claimerLng: claimer?.lng ?? null,
    });
    if (!scopeDecision.ok) {
      return res.status(403).json({
        error:
          "Your account isn't linked to a Community Pool region yet, so we can't guarantee your pay-it-forward payout for this request. " +
          "This usually resolves itself once you post a request from your area (it auto-detects your community), or an admin can set it manually. " +
          "Please resolve that first, then try claiming again.",
        reason: scopeDecision.reason,
      });
    }
    resolvedCommunityId = scopeDecision.resolvedCommunityId ?? null;
  }

  // Sensitive categories (childcare, senior_care, medical) involve vulnerable
  // people, so claiming them requires more than signup: the helper must be at
  // least "verified" trust tier AND have completed identity verification (or a
  // passed background check). Groceries-level trust is not enough to watch
  // someone's kids or check on an elderly parent. NO emergency bypass here —
  // urgency never lowers the bar for who can be alone with a vulnerable person.
  if (existingFull && isSensitiveCategory(existingFull.category)) {
    const [helperTrust] = await db
      .select({
        trust_score: usersTable.trust_score,
        help_count: usersTable.help_count,
        identity_verified: usersTable.identity_verified,
        background_check_status: usersTable.background_check_status,
      })
      .from(usersTable)
      .where(eq(usersTable.id, helperId))
      .limit(1);
    if (!helperTrust) return res.status(404).json({ error: "Helper not found" });

    const gate = evaluateSensitiveHelperGate(helperTrust);
    if (!gate.allowed) {
      return res.status(403).json({
        error:
          "This request involves care for a vulnerable person (childcare, senior care, or medical), " +
          "so it needs extra trust safeguards. To claim it, you still need to: " + gate.missing.join(", and ") + ". " +
          "Thank you for keeping our most vulnerable neighbors safe.",
        sensitive_category: existingFull.category,
        required_tier: "verified",
        current_tier: gate.tier,
        identity_cleared: gate.identity_cleared,
      });
    }
  }

  // Payout P3 (panel item 4): a paid Pay Now ("immediate") request pays its
  // helper ONLY via a Stripe Connect transfer at completion. Without a
  // payout-ready account that transfer silently skips and no retry can
  // recover it, so the helper would work unpaid. Refuse the claim here —
  // the last point where refusing costs nobody work. Pool-paid
  // pay_it_forward and goodwill requests are not gated (see
  // lib/payout-onboarding-gate.ts). The account lookup only runs for paid
  // immediate requests, so other claims make no extra query.
  if (existingFull && existingFull.payment_type === "immediate" && (existingFull.pay_it_forward_amount ?? 0) > 0) {
    const [payoutAcct] = await db
      .select({ stripe_account_id: stripeAccountsTable.stripe_account_id, payouts_enabled: stripeAccountsTable.payouts_enabled })
      .from(stripeAccountsTable)
      .where(eq(stripeAccountsTable.user_id, helperId))
      .limit(1);
    const payoutGate = evaluatePayoutOnboardingGate({
      paymentType: existingFull.payment_type,
      amount: existingFull.pay_it_forward_amount,
      stripeAccount: payoutAcct ?? null,
    });
    if (!payoutGate.allowed) {
      return res.status(403).json({
        error:
          "This is a paid request, and helpers are paid through their payout account. " +
          `To claim it, please ${payoutGate.missing} first — you can do that from your Wallet. ` +
          "Once payouts are set up, you can claim paid requests.",
        code: "payout_onboarding_required",
        payout_onboarding_status: payoutGate.status,
      });
    }
  }

  if (existingFull && existingFull.urgency !== "emergency") {
    const [helperSettings] = await db
      .select({ max_travel_miles: userSettingsTable.max_travel_miles })
      .from(userSettingsTable)
      .where(eq(userSettingsTable.user_id, helperId))
      .limit(1);
    const maxTravel = helperSettings?.max_travel_miles ?? 15;
    const [helperUser] = await db
      .select({ id: usersTable.id, lat: usersTable.lat, lng: usersTable.lng })
      .from(usersTable)
      .where(eq(usersTable.id, helperId))
      .limit(1);
    if (!helperUser) return res.status(404).json({ error: "Helper not found" });
    if (!Number.isFinite(maxTravel) || maxTravel < 0) {
      logger.error({ helper_id: helperId }, "Invalid max_travel_miles setting; refusing request claim");
      return res.status(500).json({ error: "Your travel distance setting is invalid. Please contact support." });
    }
    const hasValidCoordinates = (lat: number | null, lng: number | null) =>
      lat != null && lng != null &&
      Number.isFinite(lat) && Number.isFinite(lng) &&
      lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
    if (!hasValidCoordinates(existingFull.lat, existingFull.lng)) {
      return res.status(400).json({
        error: "This request has no verified location, so its distance cannot be checked.",
        code: "request_location_unavailable",
        max_travel_miles: maxTravel,
      });
    }
    if (!hasValidCoordinates(helperUser.lat, helperUser.lng)) {
      return res.status(400).json({
        error: "Add a valid location to your profile before claiming a non-emergency request.",
        code: "helper_location_unavailable",
        max_travel_miles: maxTravel,
      });
    }
    const dist = distanceMiles(helperUser.lat!, helperUser.lng!, existingFull.lat!, existingFull.lng!);
    if (!Number.isFinite(dist)) {
      return res.status(400).json({
        error: "The distance for this request could not be verified.",
        code: "distance_unavailable",
        max_travel_miles: maxTravel,
      });
    }
    if (dist > maxTravel) {
      return res.status(400).json({
        error: `This request is ${dist.toFixed(1)} miles away — beyond your max travel distance of ${maxTravel} miles. You can change this in Settings.`,
        distance_miles: parseFloat(dist.toFixed(1)),
        max_travel_miles: maxTravel,
      });
    }
  }

  const request = await db.transaction(async (tx) => {
    const [claimed] = await tx.update(requestsTable)
      .set({ status: "claimed", helper_id: helperId, claimed_at: new Date(), rematch_deadline: null })
      .where(and(
        eq(requestsTable.id, pParsed.data.id),
        eq(requestsTable.status, "open"),
        eq(requestsTable.moderation_status, "approved"),
      ))
      .returning();
    if (!claimed) return null;

    if (resolvedCommunityId != null) {
      await tx.update(usersTable)
        .set({ community_id: resolvedCommunityId })
        .where(eq(usersTable.id, helperId));
    }
    return claimed;
  });
  if (!request) return res.status(409).json({ error: "Request already claimed or not found" });
  if (resolvedCommunityId != null) {
    logger.info(
      { helper_id: helperId, community_id: resolvedCommunityId },
      "Auto-resolved helper community after successful claim",
    );
  }
  const [helper] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, helperId)).limit(1);
  const enriched = { ...request, requester_name: null, requester_avatar: null, helper_name: helper?.name ?? null, distance_miles: null, estimated_duration_min: null };
  broadcastRequestEvent("REQUEST_ACCEPTED", "request_updated", enriched);
  return res.json(toParticipantRequest(enriched, "helper"));
});

router.post("/requests/:id/en-route", requireAuth, requireApproved, async (req, res) => {
  const helperId = req.authenticatedUserId!;
  const pParsed = MarkEnRouteParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!pParsed.success) return res.status(400).json({ error: "Invalid" });
  const [current] = await db.select().from(requestsTable).where(eq(requestsTable.id, pParsed.data.id)).limit(1);
  if (current?.status === "en_route" && current.helper_id === helperId) return res.json(toParticipantRequest({ ...current }, "helper"));
  // Include status = 'claimed' in WHERE to make the transition atomic.
  // Without it, a concurrent cancellation or admin reassignment between the
  // caller's ownership check and this UPDATE could leave the row in an
  // inconsistent state. The UPDATE returning null → 409 (not 404) because the
  // request still exists — the caller is just no longer the assigned helper.
  const [request] = await db.update(requestsTable)
    .set({ status: "en_route", en_route_at: new Date() })
    .where(and(
      eq(requestsTable.id, pParsed.data.id),
      eq(requestsTable.helper_id, helperId),
      eq(requestsTable.status, "claimed"),
    ))
    .returning();
  if (!request) return res.status(409).json({ error: "Cannot mark en-route — request may have been cancelled or you are no longer the assigned helper." });
  const enriched = { ...request, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null };
  broadcastRequestEvent("HELPER_MOVING", "request_updated", enriched);
  return res.json(toParticipantRequest(enriched, "helper"));
});

router.post("/requests/:id/arrived", requireAuth, requireApproved, async (req, res) => {
  const helperId = req.authenticatedUserId!;
  const pParsed = MarkArrivedParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!pParsed.success) return res.status(400).json({ error: "Invalid" });
  const [current] = await db.select().from(requestsTable).where(eq(requestsTable.id, pParsed.data.id)).limit(1);
  if ((current?.status === "arrived" || current?.status === "completed") && current.helper_id === helperId) return res.json(toParticipantRequest({ ...current }, "helper"));
  // Payout P1 arrival gate: evaluate the helper's stored fix server-side
  // (freshness ≤5 min, distance to the request location, accuracy when the
  // fix carries it) and record the verdict with the transition. Recording,
  // not blocking: the adopted photo/requester-code fallback for a failed
  // GPS gate does not exist yet, so blocking would strand helpers on a
  // merely stale ping. The P3 release machine consumes the verdict.
  const [helperFix] = await db.select({
    lat: usersTable.lat,
    lng: usersTable.lng,
    location_updated_at: usersTable.location_updated_at,
  }).from(usersTable).where(eq(usersTable.id, helperId)).limit(1);
  const arrivalEvidence = current
    ? evaluateArrivalEvidence({
        fix: { lat: helperFix?.lat, lng: helperFix?.lng, updatedAt: helperFix?.location_updated_at },
        destinationLat: current.lat,
        destinationLng: current.lng,
      })
    : null;
  if (arrivalEvidence && arrivalEvidence.status !== "verified") {
    logger.warn(
      { requestId: pParsed.data.id, helperId, arrival_evidence: arrivalEvidence },
      "Arrival recorded with unverified GPS evidence",
    );
  }
  // Include status = 'en_route' to make the transition atomic — same pattern
  // as en-route above. A concurrent cancellation between check and write is
  // caught by the missing row, returning 409 not 404.
  const [request] = await db.update(requestsTable)
    .set({
      status: "arrived",
      arrived_at: new Date(),
      // Arrival evidence: the helper's last stored location at this moment.
      arrival_lat: sql`(SELECT lat FROM users WHERE id = ${helperId})`,
      arrival_lng: sql`(SELECT lng FROM users WHERE id = ${helperId})`,
      arrival_evidence_status: arrivalEvidence?.status ?? null,
      arrival_distance_m: arrivalEvidence?.distance_m ?? null,
      arrival_fix_age_seconds: arrivalEvidence?.fix_age_seconds ?? null,
    })
    .where(and(
      eq(requestsTable.id, pParsed.data.id),
      eq(requestsTable.helper_id, helperId),
      eq(requestsTable.status, "en_route"),
    ))
    .returning();
  if (!request) return res.status(409).json({ error: "Cannot mark arrived — request may have been cancelled or is not currently in en-route status." });
  const enriched = { ...request, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null };
  broadcastRequestEvent("HELPER_ARRIVED", "request_updated", enriched);
  return res.json(toParticipantRequest(enriched, "helper"));
});

router.post("/requests/:id/work-start", requireAuth, requireApproved, async (req, res) => {
  const helperId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });
  const [current] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
  if (!current) return res.status(404).json({ error: "Request not found" });
  if (current.helper_id !== helperId) return res.status(403).json({ error: "Only the assigned helper can start work." });
  if (current.work_started_at) return res.json(toParticipantRequest({ ...current }, "helper"));
  if (current.status !== "arrived") return res.status(409).json({ error: "Mark arrived before starting work." });
  const [updated] = await db.update(requestsTable)
    .set({ work_started_at: new Date(), updated_at: new Date() })
    .where(and(eq(requestsTable.id, requestId), eq(requestsTable.helper_id, helperId), eq(requestsTable.status, "arrived")))
    .returning();
  if (!updated) return res.status(409).json({ error: "Could not record work start." });
  broadcast({ type: "request_updated", payload: updated });
  return res.json(toParticipantRequest({ ...updated }, "helper"));
});

router.post("/requests/:id/no-show-notify", requireAuth, requireApproved, async (req, res) => {
  const helperId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });
  const [current] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
  if (!current) return res.status(404).json({ error: "Request not found" });
  if (current.helper_id !== helperId) return res.status(403).json({ error: "Only the assigned helper can notify for no-show." });
  if (!current.arrived_at || current.status !== "arrived") return res.status(409).json({ error: "Record arrival before notifying the requester." });
  const [updated] = await db.update(requestsTable)
    .set({ no_show_notified_at: current.no_show_notified_at ?? new Date(), updated_at: new Date() })
    .where(and(eq(requestsTable.id, requestId), eq(requestsTable.helper_id, helperId), eq(requestsTable.status, "arrived")))
    .returning();
  if (!updated) return res.status(409).json({ error: "Could not record no-show notice." });
  sendPushToUser(updated.requester_id, {
    title: "Your helper is waiting",
    body: `Your helper arrived for "${updated.title}" and is waiting to meet you.`,
    notifType: "task_accepted",
    requestId: updated.id,
  }).catch((err) => logger.warn({ err, requestId }, "no-show notify push failed"));
  return res.json(toParticipantRequest({ ...updated }, "helper"));
});

router.post("/requests/:id/no-show", requireAuth, requireApproved, async (req, res) => {
  const helperId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });
  const [current] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
  if (!current) return res.status(404).json({ error: "Request not found" });
  if (current.helper_id !== helperId) return res.status(403).json({ error: "Only the assigned helper can report a no-show." });
  if (!cancellationFeesEnabled()) {
    return res.status(409).json({ error: "No-show settlement is not available yet." });
  }
  if (current.status === "completed" || current.status === "cancelled") {
    return res.status(409).json({ error: "Request is already closed." });
  }
  const ev = checkNoShowEvidence({
    arrivedAt: current.arrived_at,
    noShowNotifiedAt: current.no_show_notified_at,
    workStartedAt: current.work_started_at,
  });
  if (!ev.ok) return res.status(409).json({ error: ev.reason });
  const [updated] = await db.update(requestsTable)
    .set({ status: "cancelled", cancelled_at: new Date(), updated_at: new Date() })
    .where(and(eq(requestsTable.id, requestId), eq(requestsTable.helper_id, helperId), eq(requestsTable.status, "arrived")))
    .returning();
  if (!updated) return res.status(409).json({ error: "Request could not be closed as no-show." });
  const settlement = await settleRequestCancellation({ request: current, actor: "no_show", stripeClient: _stripe ?? undefined });
  broadcastRequestEvent("REQUEST_CANCELLED", "request_updated", updated);
  return res.json({ ...toParticipantRequest({ ...updated }, "helper"), settlement: settlement.policy, refund_initiated: settlement.refund.refunded > 0 });
});

// ─── Cancel ───────────────────────────────────────────────────────────────────
// Two roles, two semantics:
//
//  Helper cancels (no-show / drop):
//    • Sets status back to "open", clears helper_id and all progress timestamps.
//    • The request re-enters the pool — fair to the requester who still needs help.
//    • Records cancelled_at for audit; does NOT decrement help_count (was 0 for
//      this request anyway — help_count is incremented only on completion).
//    • Cannot cancel after "completed" (guard prevents it).
//
//  Requester cancels (withdraw):
//    • Sets status to "cancelled", records cancelled_at.
//    • Cannot cancel if already "completed" (guard prevents it).
//    • CAN cancel even after a helper is "en_route" or "arrived" — rare but valid
//      (e.g. emergency arose). If a helper is en-route/arrived the requester
//      should confirm, but that UX gate lives on the client (window.confirm).
//      Server records the cancellation fairly regardless.
//
// Concurrency note: the WHERE clause on each branch is the atomic guard.
// Two simultaneous cancel calls from different sessions resolve safely —
// the second UPDATE returns 0 rows → 409.
// Helper-side cancel reasons. 'request_changed' means the requester altered the
// task/address/timing out from under the helper — that drop is not the helper's
// fault, so it is exempt from the no_show_count increment below. The other
// reasons are genuine drops and count normally.
router.post("/requests/:id/cancel-choice", requireAuth, requireApproved, async (req, res) => {
  const requestId = Number(req.params["id"]);
  const parsed = z.object({ choice: z.enum(["rematch", "cancel"]) }).safeParse(req.body);
  if (!Number.isInteger(requestId) || requestId <= 0 || !parsed.success) {
    return res.status(400).json({ error: "Choose rematch or cancel." });
  }
  const [current] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
  if (!current) return res.status(404).json({ error: "Request not found." });
  if (current.requester_id !== req.authenticatedUserId) return res.status(403).json({ error: "Only the requester can choose what happens next." });
  if (current.cancellation_policy_version !== CANCELLATION_POLICY_VERSION) {
    return res.status(409).json({ error: "This request does not use the current cancellation choice flow." });
  }
  if (current.status !== "helper_cancelled_pending_choice") {
    const alreadyApplied = parsed.data.choice === "rematch"
      ? current.status === "open" && current.rematch_deadline != null
      : current.status === "cancelled" && current.helper_cancelled_at != null;
    if (alreadyApplied) return res.json({ ...toParticipantRequest({ ...current }, "requester"), idempotent: true });
    return res.status(409).json({ error: "The cancellation choice window has ended or another choice was already applied." });
  }
  const now = new Date();
  if (!current.cancel_choice_deadline || current.cancel_choice_deadline.getTime() <= now.getTime()) {
    return res.status(409).json({ error: "The 5-minute choice window has ended. The request is being refunded." });
  }

  if (parsed.data.choice === "cancel") {
    const [cancelled] = await db.update(requestsTable).set({
      status: "cancelled",
      cancelled_at: now,
      cancel_choice_deadline: null,
      rematch_deadline: null,
      updated_at: now,
    }).where(and(
      eq(requestsTable.id, requestId),
      eq(requestsTable.requester_id, req.authenticatedUserId!),
      eq(requestsTable.status, "helper_cancelled_pending_choice"),
      sql`${requestsTable.cancel_choice_deadline} > ${now}`,
    )).returning();
    if (!cancelled) return res.status(409).json({ error: "The choice window ended before the cancellation could be recorded." });
    const settlement = await settleRequestCancellation({
      request: { ...cancelled, helper_id: current.last_cancelled_by_helper_id },
      actor: "helper",
      reason: "requester_chose_cancel_after_helper_cancel",
      stripeClient: _stripe ?? undefined,
    });
    if (settlement.status === "needs_review") {
      const recipients = new Set([cancelled.requester_id, current.last_cancelled_by_helper_id].filter((id): id is number => id != null));
      for (const userId of recipients) {
        sendPushToUser(userId, {
          title: "Service payment refunded; travel is under review",
          body: "The service payment is being refunded. A separate authorized travel expense is not charged unless an administrator verifies it.",
          requestId,
          notifType: "task_accepted",
        }).catch((err) => logger.warn({ err, requestId, userId }, "travel review notice push failed"));
      }
    }
    broadcastRequestEvent("REQUEST_CANCELLED", "request_updated", cancelled);
    if (current.last_cancelled_by_helper_id) {
      sendPushToUser(current.last_cancelled_by_helper_id, {
        title: "Request cancelled",
        body: "The requester chose a full service refund after your cancellation.",
        requestId,
        notifType: "task_accepted",
      }).catch((err) => logger.warn({ err, requestId }, "push: helper cancellation result failed"));
    }
    return res.json({ ...toParticipantRequest({ ...cancelled }, "requester"), settlement: settlement.policy, message: "Request cancelled. The full service payment is being refunded." });
  }

  const rematchDeadline = new Date(now.getTime() + 15 * 60 * 1000);
  const [reopened] = await db.update(requestsTable).set({
    status: "open",
    helper_id: null,
    claimed_at: null,
    en_route_at: null,
    arrived_at: null,
    arrival_lat: null,
    arrival_lng: null,
    arrival_evidence_status: null,
    arrival_distance_m: null,
    arrival_fix_age_seconds: null,
    no_show_notified_at: null,
    work_started_at: null,
    cancel_choice_deadline: null,
    rematch_deadline: rematchDeadline,
    updated_at: now,
    expiry_nudge_sent_at: null,
  }).where(and(
    eq(requestsTable.id, requestId),
    eq(requestsTable.requester_id, req.authenticatedUserId!),
    eq(requestsTable.status, "helper_cancelled_pending_choice"),
    sql`${requestsTable.cancel_choice_deadline} > ${now}`,
  )).returning();
  if (!reopened) return res.status(409).json({ error: "The choice window ended before rematching could begin." });
  const enriched = { ...reopened, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null };
  broadcastRequestEvent("REQUEST_CREATED", "request_updated", enriched);
  const alert = nearbyRequestAlert(reopened);
  sendPushToNearbyHelpers(reopened.lat, reopened.lng, alert.radiusMiles, alert.payload, reopened.last_cancelled_by_helper_id ?? undefined)
    .catch((err) => logger.warn({ err, requestId }, "push: rematch delivery failed"));
  sendPushToUser(reopened.requester_id, {
    title: "Rematching started",
    body: "A replacement helper has 15 minutes to accept. If no one accepts, the service payment is refunded automatically.",
    requestId,
    notifType: "task_accepted",
  }).catch((err) => logger.warn({ err, requestId }, "push: rematch confirmation failed"));
  return res.json({ ...toParticipantRequest(enriched, "requester"), message: "Rematching started for 15 minutes. If no helper accepts, the full service payment is refunded." });
});

const HelperCancelReasons = ["traffic", "safety", "request_changed", "other"] as const;
const CancelRequestBody = z.object({
  reason: z.enum(HelperCancelReasons).optional(),
}).optional();

router.post("/requests/:id/cancel", requireAuth, async (req, res) => {
  const callerId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });

  const bodyParsed = CancelRequestBody.safeParse(req.body);
  const cancelReason = bodyParsed.success ? bodyParsed.data?.reason : undefined;

  // Fetch current state to determine caller's role
  const [existing] = await db
    .select({
      id: requestsTable.id,
      title: requestsTable.title,
      status: requestsTable.status,
      urgency: requestsTable.urgency,
      payment_type: requestsTable.payment_type,
      pay_it_forward_amount: requestsTable.pay_it_forward_amount,
      requester_id: requestsTable.requester_id,
      helper_id: requestsTable.helper_id,
      hub_id: requestsTable.hub_id,
      arrived_at: requestsTable.arrived_at,
      work_started_at: requestsTable.work_started_at,
      arrival_lat: requestsTable.arrival_lat,
      arrival_lng: requestsTable.arrival_lng,
      no_show_notified_at: requestsTable.no_show_notified_at,
      lat: requestsTable.lat,
      lng: requestsTable.lng,
      cancellation_policy_version: requestsTable.cancellation_policy_version,
      travel_authorization_status: requestsTable.travel_authorization_status,
      travel_authorization_required: requestsTable.travel_authorization_required,
      travel_authorization_intent_id: requestsTable.travel_authorization_intent_id,
      travel_authorization_max_cents: requestsTable.travel_authorization_max_cents,
      travel_authorization_expires_at: requestsTable.travel_authorization_expires_at,
      helper_cancelled_at: requestsTable.helper_cancelled_at,
      last_cancelled_by_helper_id: requestsTable.last_cancelled_by_helper_id,
      rematch_deadline: requestsTable.rematch_deadline,
    })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!existing) return res.status(404).json({ error: "Request not found" });
  const alreadyReleasedByCaller = existing.last_cancelled_by_helper_id === callerId
    && existing.helper_cancelled_at !== null
    && (
      existing.status === "helper_cancelled_pending_choice"
      || (existing.status === "open" && existing.rematch_deadline !== null)
      || existing.status === "cancelled"
    );
  if (alreadyReleasedByCaller) {
    return res.json({
      id: requestId,
      idempotent: true,
      message: "This helper release was already recorded.",
    });
  }
  if (existing.status === "completed") {
    return res.status(409).json({ error: "Cannot cancel a completed request." });
  }
  if (existing.status === "cancelled") {
    return res.status(409).json({ error: "Request is already cancelled." });
  }

  const isHelper   = existing.helper_id === callerId;
  const isRequester = existing.requester_id === callerId;

  if (!isHelper && !isRequester) {
    return res.status(403).json({ error: "You are not associated with this request." });
  }

  let updated;

  if (isHelper && existing.work_started_at && cancellationFeesEnabled()) {
    // Half-done work is not re-dispatched: close it and hold the money until
    // an administrator decides the completed share.
    const [closed] = await db
      .update(requestsTable)
      .set({ status: "cancelled", cancelled_at: new Date(), updated_at: new Date(), last_cancelled_by_helper_id: callerId })
      .where(and(
        eq(requestsTable.id, requestId),
        eq(requestsTable.helper_id, callerId),
        sql`${requestsTable.status} NOT IN ('completed', 'cancelled')`,
      ))
      .returning();
    if (!closed) return res.status(409).json({ error: "Request could not be released — it may have already changed state." });
    const settlement = await settleRequestCancellation({ request: closed, actor: "helper", reason: cancelReason, stripeClient: _stripe ?? undefined });
    if (settlement.status === "needs_review") {
      for (const userId of new Set([closed.requester_id, callerId])) {
        sendPushToUser(userId, {
          title: "Cancellation review opened",
          body: "Submit relevant completed-work records within 48 hours. A reminder arrives after 24 hours; an administrator decides within 5 business days.",
          requestId,
          notifType: "task_accepted",
        }).catch((err) => logger.warn({ err, requestId, userId }, "cancellation review notice push failed"));
      }
    }
    broadcastRequestEvent("REQUEST_CANCELLED", "request_updated", closed);
    return res.json({ ...toParticipantRequest({ ...closed }, "helper"), settlement_status: settlement.status, message: "Work stopped. Submit completed-work evidence within 48 hours." });
  }

  if (isHelper) {
    if (
      existing.cancellation_policy_version === CANCELLATION_POLICY_VERSION &&
      !existing.work_started_at
    ) {
      const now = new Date();
      const choiceDeadline = new Date(now.getTime() + 5 * 60 * 1000);
      const [pendingChoice] = await db.update(requestsTable).set({
        status: "helper_cancelled_pending_choice",
        helper_id: null,
        helper_cancelled_at: now,
        cancel_choice_deadline: choiceDeadline,
        rematch_deadline: null,
        updated_at: now,
        last_helper_cancel_reason: cancelReason ?? null,
        last_cancelled_by_helper_id: callerId,
      }).where(and(
        eq(requestsTable.id, requestId),
        eq(requestsTable.helper_id, callerId),
        sql`${requestsTable.status} NOT IN ('completed', 'cancelled')`,
        isNull(requestsTable.work_started_at),
      )).returning();
      if (!pendingChoice) {
        return res.status(409).json({ error: "Request changed before the cancellation could be recorded." });
      }
      const forgiven = cancelReason === "request_changed";
      if (!forgiven) {
        db.update(usersTable)
          .set({ no_show_count: sql`${usersTable.no_show_count} + 1` })
          .where(eq(usersTable.id, callerId))
          .catch((err) => logger.warn({ err, helper_id: callerId }, "no_show_count increment failed"));
      }
      broadcast({ type: "request_updated", payload: pendingChoice });
      sendPushToUser(pendingChoice.requester_id, {
        title: "Your helper cancelled before work started",
        body: "Choose rematching within 5 minutes, or cancel for a full service refund. If you do not choose, the request is cancelled and refunded automatically.",
        requestId,
        notifType: "task_accepted",
      }).catch((err) => logger.warn({ err, requestId }, "push: helper cancellation choice notice failed"));
      return res.json({
        ...toParticipantRequest({ ...pendingChoice }, "helper"),
        message: "The requester has 5 minutes to choose rematching or a full refund.",
      });
    }
    // Helper releases claim — re-open for a new helper
    [updated] = await db
      .update(requestsTable)
      .set({
        status: "open",
        helper_id: null,
        claimed_at: null,
        en_route_at: null,
        arrived_at: null,
        arrival_lat: null,
        arrival_lng: null,
        arrival_evidence_status: null,
        arrival_distance_m: null,
        arrival_fix_age_seconds: null,
        work_started_at: null,
        no_show_notified_at: null,
        cancelled_at: new Date(),
        // Rematch gets a fresh expiry window (cleanup counts open expiry
        // from greatest(created_at, updated_at)) and a fresh pre-expiry
        // nudge — a late helper drop must not expire the request at once.
        updated_at: new Date(),
        expiry_nudge_sent_at: null,
        last_helper_cancel_reason: cancelReason ?? null,
        last_cancelled_by_helper_id: callerId,
      })
      .where(
        and(
          eq(requestsTable.id, requestId),
          eq(requestsTable.helper_id, callerId),
          sql`${requestsTable.status} NOT IN ('completed', 'cancelled')`
        )
      )
      .returning();

    if (!updated) {
      return res.status(409).json({ error: "Request could not be released — it may have already changed state." });
    }

    // Increment no_show_count — fire-and-forget, never blocks the response.
    // This counter lets requesters see a helper's abandonment history on their
    // public profile before picking them for a sensitive request.
    //
    // Exception: 'request_changed' means the requester altered the task/address
    // out from under the helper after they'd already claimed it — that's not a
    // genuine no-show and must not be held against the helper's record.
    const isForgiven = cancelReason === "request_changed";
    if (!isForgiven) {
      db.update(usersTable)
        .set({ no_show_count: sql`${usersTable.no_show_count} + 1` })
        .where(eq(usersTable.id, callerId))
        .catch(err => logger.warn({ err, helper_id: callerId }, "no_show_count increment failed"));
    }

    const enriched = { ...updated, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null };
    broadcastRequestEvent("REQUEST_CREATED", "request_updated", enriched); // re-open → back in the pool
    // Best-effort rematch at the same price: push nearby helpers exactly
    // as creation would (the cancelling helper is excluded), and tell the
    // requester they can wait for a replacement or cancel for a refund.
    // Previously re-open was broadcast-only — helpers who weren't watching
    // the map never knew, and the requester was never told.
    const rematchUrgent = updated.urgency === "emergency" || updated.urgency === "high";
    sendPushToNearbyHelpers(updated.lat, updated.lng, rematchUrgent ? 15 : 5, {
      title: updated.urgency === "emergency" ? "🚨 EMERGENCY — Help Needed Now!" : rematchUrgent ? "🔴 Urgent Request Nearby" : "💙 Help Request Near You",
      body: updated.title,
      urgency: updated.urgency,
      requestId: updated.id,
      notifType: updated.urgency === "emergency" ? "emergency" : "nearby_requests",
    }, callerId).catch(err => logger.warn({ err, requestId }, "push: rematch nearby delivery failed — request still re-opened"));
    // Pay Now amounts live in pay_it_forward_amount. Emergencies go live
    // before checkout, so never promise them a refund here.
    const paidUpFront = updated.payment_type === "immediate" && (updated.pay_it_forward_amount ?? 0) > 0 && updated.urgency !== "emergency";
    sendPushToUser(updated.requester_id, {
      title: "Your helper can't make it",
      body: paidUpFront
        ? `We're finding a replacement helper for "${updated.title}" at the same price — no extra charge. Prefer not to wait? Cancel the request anytime for a full refund.`
        : `We're finding a replacement helper for "${updated.title}" at the same price. Prefer not to wait? You can cancel the request anytime.`,
      notifType: "task_accepted",
      requestId: updated.id,
    }).catch(err => logger.warn({ err, requestId }, "push: helper-cancel requester notice failed"));
    logger.info(
      { request_id: requestId, helper_id: callerId, reason: cancelReason ?? null, no_show_forgiven: isForgiven },
      "Helper released claim — request re-opened"
    );
    return res.json({
      ...toParticipantRequest(enriched, "helper"),
      message: isForgiven
        ? "Claim released. Since the request changed, this won't count against your record."
        : "Claim released. The request is back in the pool for another helper.",
    });
  }

  // Requester withdraws
  [updated] = await db
    .update(requestsTable)
    .set({ status: "cancelled", cancelled_at: new Date() })
    .where(
      and(
        eq(requestsTable.id, requestId),
        eq(requestsTable.requester_id, callerId),
        sql`${requestsTable.status} NOT IN ('completed', 'cancelled')`
      )
    )
    .returning();

  if (!updated) {
    return res.status(409).json({ error: "Request could not be cancelled — it may have already changed state." });
  }

  const enriched = { ...updated, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null };
  broadcastRequestEvent("REQUEST_CANCELLED", "request_updated", enriched);
  // Settle from the row as it was cancelled, not the earlier read.
  const settlement = await settleRequestCancellation({
    request: updated,
    actor: "requester",
    reason: cancelReason,
    stripeClient: _stripe ?? undefined,
  });
  if (settlement.status === "needs_review" && updated.helper_id != null) {
    for (const userId of new Set([updated.requester_id, updated.helper_id])) {
      sendPushToUser(userId, {
        title: "Cancellation review opened",
        body: "Submit relevant completed-work records within 48 hours. A reminder arrives after 24 hours; an administrator decides within 5 business days.",
        requestId,
        notifType: "task_accepted",
      }).catch((err) => logger.warn({ err, requestId, userId }, "cancellation review notice push failed"));
    }
  }
  const refund = settlement.refund;
  logger.info({ request_id: requestId, requester_id: callerId, settlement: settlement.policy, refund }, "Requester withdrew request");
  return res.json({
    ...toParticipantRequest(enriched, "requester"),
    settlement: settlement.policy,
    settlement_status: settlement.status,
    refund_initiated: refund.refunded > 0,
    message: refund.refunded > 0
      ? `Request withdrawn. Your ${refund.amount.toFixed(2)} refund is being processed.`
      : refund.failed > 0
        ? "Request withdrawn. Your refund could not be processed automatically — support@niakofa.com can help."
        : "Request withdrawn.",
  });
});


// ── Payout P3 slice 2: the external Stripe transfer for a completed
// immediate-pay request, gated on the adopted release policy
// (lib/payout-release-policy). Completion alone no longer releases money:
// at completion time the policy is evaluated and the transfer is DEFERRED
// (requester not yet confirmed, 24h backstop not yet elapsed, unverified
// arrival, or an open dispute). The transfer fires when the requester
// confirms completion (confirm-completion route) — executeHelperPayout is
// idempotent via its payout_operations key, so a repeat attempt after a
// failure is safe. The 24h auto-release worker (P3 slice 3,
// lib/scheduler.ts processPayoutAutoReleases) is the remaining trigger.
// Internal pool/wallet ledger credits at completion are unchanged: they
// are reversible ledger entries (dispute clawbacks already exist); only
// the external Stripe transfer is release-gated.
/**
 * Active-dispute hold summary for the release policy (amount-level
 * splitting): an active dispute (status "open" OR "under_review" —
 * ACTIVE_DISPUTE_STATUSES, the same set the wallet cashout hold uses)
 * that did not quantify an amount holds the FULL payout (disputeOpen);
 * quantified active disputes hold only the sum of their contested
 * amounts, and the undisputed remainder can release. Counting only
 * "open" let the 24h auto-release worker pay out while an admin had a
 * dispute under review.
 */
async function getOpenDisputeHold(requestId: number): Promise<{ disputeOpen: boolean; disputedAmount: number }> {
  const rows = await db.select({ disputed_amount: disputesTable.disputed_amount }).from(disputesTable)
    .where(and(eq(disputesTable.request_id, requestId), inArray(disputesTable.status, [...ACTIVE_DISPUTE_STATUSES])));
  let disputedAmount = 0;
  for (const row of rows) {
    if (row.disputed_amount == null) return { disputeOpen: true, disputedAmount: 0 };
    disputedAmount += row.disputed_amount;
  }
  return { disputeOpen: false, disputedAmount };
}

async function attemptImmediateStripePayout(
  request: typeof requestsTable.$inferSelect,
  override?: { amountDollars: number; operationKey: string },
): Promise<void> {
  const helperId = request.helper_id;
  if (helperId == null) return;
  const payoutAmount = override?.amountDollars ?? request.pay_it_forward_amount;
  // ── Real Stripe payout for immediate-pay completed requests ───────────────
  // Only fires when: payment_type === "immediate", amount > 0, Stripe configured,
  // and helper has a Connect account with payouts enabled.
  if (
    request.payment_type === "immediate" &&
    payoutAmount &&
    payoutAmount > 0 &&
    _stripe
  ) {
    let stripeAcct: typeof stripeAccountsTable.$inferSelect | undefined;
    try {
      [stripeAcct] = await db
        .select()
        .from(stripeAccountsTable)
        .where(eq(stripeAccountsTable.user_id, helperId))
        .limit(1);

      if (!stripeAcct) {
        logger.warn({ helper_id: helperId, request_id: request.id }, "No Stripe account found for helper");
      } else if (!stripeAcct.payouts_enabled) {
        logger.info({ helper_id: helperId, request_id: request.id }, "Payouts disabled for helper account");
      } else if (stripeAcct.stripe_account_id) {
        const amountCents = Math.round(payoutAmount * 100);
        const platformFeeCents = 0; // Helpers keep 100% of accepted compensation; any platform fee is requester-side

        logger.info({ 
          helper_id: helperId, 
          request_id: request.id,
          amount_usd: (amountCents / 100).toFixed(2),
          platform_fee_usd: (platformFeeCents / 100).toFixed(2)
        }, "Processing Stripe transfer");

        const { executeHelperPayout } = await import("../lib/payout-service");
        const transfer = await executeHelperPayout({
          request_id: request.id,
          helper_id: helperId,
          requester_id: request.requester_id,
          amount_cents: amountCents,
          platform_fee_cents: platformFeeCents,
          stripe_account_id: stripeAcct.stripe_account_id,
          request_title: request.title,
          ...(override ? { operation_key: override.operationKey } : {}),
        }, 1, _stripe);

        logger.info({ 
          helper_id: helperId, 
          request_id: request.id,
          transfer_id: transfer.id,
          amount_transferred: ((amountCents - platformFeeCents) / 100).toFixed(2)
        }, "Stripe transfer completed successfully");

        broadcast({
          type: "payout_sent",
          payload: {
            helper_id: helperId,
            amount: (amountCents - platformFeeCents) / 100,
            transfer_id: transfer.id,
          },
        });
      }
    } catch (err: unknown) {
      // Non-fatal — wallet was already credited, but payout must be retried
      logger.error({ 
        err, 
        request_id: request.id,
        helper_id: helperId,
        stripe_account_id: stripeAcct?.stripe_account_id
      }, "Stripe payout failed — enqueuing retry");
      
      // Enqueue for exponential-backoff retry via BullMQ (up to 5 attempts)
      if (stripeAcct?.stripe_account_id) {
        const amountCents = Math.round((payoutAmount ?? 0) * 100);
        const platformFeeCents = 0;
        enqueuePayoutRetry({
          request_id:         request.id,
          helper_id:          helperId,
          requester_id:       request.requester_id,
          amount_cents:       amountCents,
          platform_fee_cents: platformFeeCents,
          stripe_account_id:  stripeAcct.stripe_account_id,
          request_title:      request.title,
          ...(override ? { operation_key: override.operationKey } : {}),
        }).catch((err) => {
          logger.error({ err, request_id: request.id }, "Failed to enqueue payout retry");
        });
      }
    }
  }

}

export async function releaseImmediatePayoutIfReleasable(request: typeof requestsTable.$inferSelect): Promise<void> {
  if (request.payment_type !== "immediate" || !(request.pay_it_forward_amount && request.pay_it_forward_amount > 0)) return;
  // Fail CLOSED on gate-read errors: if the dispute state cannot be
  // read, the payout is held, never released. An unknown dispute state
  // must not be treated as "no dispute" — the release is retried by the
  // next trigger (repeat confirmation, dispute close, auto-release
  // worker), all of which re-evaluate this gate.
  let hold: { disputeOpen: boolean; disputedAmount: number };
  try {
    hold = await getOpenDisputeHold(request.id);
  } catch (err) {
    logger.error({ err, request_id: request.id, helper_id: request.helper_id }, "Payout release held — dispute hold check failed (fail closed)");
    return;
  }
  const evaluation = evaluatePayoutRelease({
    completedAt: request.completed_at,
    requesterConfirmedAt: request.requester_confirmed_at,
    arrivalEvidenceStatus: request.arrival_evidence_status,
    amount: request.pay_it_forward_amount,
    disputeOpen: hold.disputeOpen,
    disputedAmount: hold.disputedAmount,
  });
  if (!evaluation.releasable) {
    logger.info({ request_id: request.id, helper_id: request.helper_id, decision: evaluation.decision }, "Stripe payout deferred by release policy");
    return;
  }

  const fullCents = Math.round(request.pay_it_forward_amount * 100);
  const targetCents = Math.round(evaluation.releasable_amount * 100);
  if (request.helper_id == null) return;
  // Same fail-closed rule for the already-paid read: without it the
  // tranche math cannot prove what has already moved, so hold.
  let operations: { amount_cents: number; state: string; operation_key: string }[];
  try {
    operations = await db
      .select({ amount_cents: payoutOperationsTable.amount_cents, state: payoutOperationsTable.state, operation_key: payoutOperationsTable.operation_key })
      .from(payoutOperationsTable)
      .where(and(
        eq(payoutOperationsTable.request_id, request.id),
        eq(payoutOperationsTable.helper_id, request.helper_id),
      ));
  } catch (err) {
    logger.error({ err, request_id: request.id, helper_id: request.helper_id }, "Payout release held — payout operations check failed (fail closed)");
    return;
  }
  const hasTranche = operations.some((op) => op.operation_key.includes("-tranche-"));
  if (targetCents >= fullCents && !hasTranche) {
    // Full release and no tranche was ever paid: the original
    // single-transfer path, unchanged (idempotent on its default key,
    // including when the full payout already completed before any
    // dispute was filed).
    await attemptImmediateStripePayout(request);
    return;
  }

  // Tranche release (dispute-split, or topping up after one): transfer
  // only the releasable target minus what earlier tranches already
  // completed. Each tranche carries its own payout_operations key
  // keyed by the releasable target, so a later release (dispute closed,
  // remainder now releasable) tops up exactly the difference and a
  // repeat evaluation is idempotent.
  const alreadyPaidCents = operations
    .filter((op) => op.state === "completed")
    .reduce((sum, op) => sum + op.amount_cents, 0);
  if (operations.some((op) => op.state === "claimed")) {
    // A tranche transfer is in flight; wait for it to settle rather
    // than risk a second transfer racing it.
    logger.info({ request_id: request.id, helper_id: request.helper_id, decision: evaluation.decision }, "Stripe payout tranche deferred — earlier tranche still in flight");
    return;
  }
  const trancheCents = targetCents - alreadyPaidCents;
  if (trancheCents <= 0) return;
  await attemptImmediateStripePayout(request, {
    amountDollars: trancheCents / 100,
    operationKey: `payout-${request.id}-${request.helper_id}-tranche-${targetCents}`,
  });
}

router.post("/requests/:id/complete", requireAuth, requireApproved, async (req, res) => {
  const helperId = req.authenticatedUserId!;
  const completionOperationKey = String(req.header("Idempotency-Key") ?? "").trim();
  if (completionOperationKey.length > 128) {
    return res.status(400).json({ error: "Idempotency-Key must be 128 characters or fewer." });
  }
  const pParsed = CompleteRequestParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!pParsed.success) {
    return res.status(400).json({ error: "Invalid request id", details: pParsed.error.issues });
  }
  // Parse the optional body. helper_id is derived from the auth token and
  // is NEVER required in the body (sending it is accepted for backward compat
  // but the server always uses req.authenticatedUserId, never the body value).
  // notes is the only body field the handler may use in future.
  // We accept an empty body or missing body gracefully.
  const bParsed = CompleteRequestBody.safeParse(req.body ?? {});
  if (!bParsed.success) {
    // Body is entirely optional — only reject if something was sent AND invalid
    // (e.g. notes is not a string). An empty / missing body always passes.
    const hasBody = req.body && Object.keys(req.body).length > 0;
    if (hasBody) {
      return res.status(400).json({ error: "Invalid request body", details: bParsed.error?.issues });
    }
  }

  // Completion triggers wallet, pool, trust, and payout side effects below.
  // Never replay those effects when a mobile client retries after a timeout.
  const [alreadyCompleted] = await db
    .select()
    .from(requestsTable)
    .where(and(eq(requestsTable.id, pParsed.data.id), eq(requestsTable.helper_id, helperId), eq(requestsTable.status, "completed")))
    .limit(1);
  if (alreadyCompleted) {
    return res.json({ ...toParticipantRequest({ ...alreadyCompleted }, "helper"), idempotent_replay: true });
  }

  if (completionOperationKey) {
    const [keyedCompletion] = await db
      .select({ id: requestsTable.id })
      .from(requestsTable)
      .where(and(
        eq(requestsTable.helper_id, helperId),
        eq(requestsTable.completion_operation_key, completionOperationKey),
      ))
      .limit(1);
    if (keyedCompletion && keyedCompletion.id !== pParsed.data.id) {
      return res.status(409).json({ error: "This completion key was already used for another request." });
    }
  }

  // Status guard makes completion idempotent: a request can only transition to
  // completed ONCE, so every side effect below (help_count, pool front,
  // guaranteed minimum, payout) fires exactly once even on repeated calls.
  // Arrival is part of the guard: completion pays the helper, so it requires
  // the arrived transition (which records arrived_at + arrival coordinates)
  // first — a claimed/en_route request must not complete, and collect, with
  // no arrival evidence. The client sequences en-route → arrived → complete
  // for its "I'm here" action.
  const [request] = await db.update(requestsTable)
    .set({
      status: "completed",
      completed_at: new Date(),
      completion_operation_key: completionOperationKey || null,
    })
    .where(and(
      eq(requestsTable.id, pParsed.data.id),
      eq(requestsTable.helper_id, helperId),
      eq(requestsTable.status, "arrived"),
      isNotNull(requestsTable.arrived_at),
    ))
    .returning();
  if (!request) {
    const [current] = await db
      .select({ status: requestsTable.status, helper_id: requestsTable.helper_id })
      .from(requestsTable)
      .where(eq(requestsTable.id, pParsed.data.id))
      .limit(1);
    if (current?.helper_id === helperId && (current.status === "claimed" || current.status === "en_route" || current.status === "arrived")) {
      return res.status(409).json({
        error: "Mark arrived before completing — completion requires recorded arrival.",
        request_id: pParsed.data.id,
      });
    }
    return res.status(404).json({
      error: "Request not found, already completed, or you are not the assigned helper",
      request_id: pParsed.data.id
    });
  }

  // Capture pre-increment stats for tier-change detection + name for gratitude prompt.
  // community_id is also fetched here so pool ledger writes can be scoped correctly.
  const [helperBefore] = await db
    .select({
      help_count:   usersTable.help_count,
      trust_score:  usersTable.trust_score,
      name:         usersTable.name,
      community_id: usersTable.community_id,
    })
    .from(usersTable)
    .where(eq(usersTable.id, helperId))
    .limit(1);

  // Increment help_count
  await db.update(usersTable)
    .set({ help_count: sql`${usersTable.help_count} + 1` })
    .where(eq(usersTable.id, helperId));

  // Trust-score participation bump: +1 per completed job, capped at 80.
  // Participation raises a helper from the low starting default regardless of
  // how any later rating turns out (low-quality jobs still count — that's the
  // point). Cap is deliberately below the 85 threshold trust-tiers.ts needs
  // to leave "member", so volume alone can never buy tier advancement.
  await db.update(usersTable)
    .set({ trust_score: sql`LEAST(80, COALESCE(${usersTable.trust_score}, 0) + 1)` })
    .where(eq(usersTable.id, helperId));

  // ── Tier stickiness: advance highest_tier_reached when quality gate passes ─
  // After the participation bump, re-read the fresh stats and check whether the
  // helper has crossed a tier threshold AND passes the quality gate (avg rating
  // ≥ 4.0 for trusted/elite/anchor).  highest_tier_reached can only go up.
  try {
    const [refreshed] = await db
      .select({
        trust_score:           usersTable.trust_score,
        help_count:            usersTable.help_count,
        highest_tier_reached:  usersTable.highest_tier_reached,
      })
      .from(usersTable)
      .where(eq(usersTable.id, helperId))
      .limit(1);

    if (refreshed) {
      // Hub-leadership trust bonus: approved hub leaders earn extra trust-score
      // credit based on how long they've been active (3–6m→+2, 6–12m→+4, 12m+→+6).
      // This closes the documented gap: "Trust tiers currently plateau at a
      // platform-wide reputation — hub leadership doesn't feed back into it."
      // The bonus is applied only at tier-advancement evaluation — it does NOT
      // modify the stored trust_score column so the behavioral reputation metric
      // remains clean. If the DB lookup fails, we fall through without the bonus.
      let leadershipBonus = 0;
      try {
        const [leaderRecord] = await db
          .select({ approved: hubCommunityLeadersTable.approved, approved_at: hubCommunityLeadersTable.approved_at })
          .from(hubCommunityLeadersTable)
          .where(and(eq(hubCommunityLeadersTable.user_id, helperId), eq(hubCommunityLeadersTable.approved, true)))
          .limit(1);
        if (leaderRecord) {
          leadershipBonus = activeHubLeadershipBonus(leaderRecord.approved_at, leaderRecord.approved);
        }
      } catch (error) {
        logHandledFailure("requests.optional-leadership-bonus", error);
      }

      // Effective score for tier computation includes leadership bonus.
      // CAP: hub leadership bonus can push a helper into "trusted" (score ≥ 90)
      // but not past it — bonus alone must not enable elite (95) or anchor (95+)
      // progression. We cap the contribution of the bonus at 90 so helpers who
      // are long-time leaders can reach trusted-tier, but the quality gate (4.0
      // avg rating, 15+ completions) is still the gate for the upper tiers.
      const baseScore = refreshed.trust_score ?? 0;
      const cappedBonus = Math.min(leadershipBonus, Math.max(0, 90 - baseScore));
      const effectiveScore = Math.min(100, baseScore + cappedBonus);
      const computedTier  = getTrustTier(effectiveScore, refreshed.help_count ?? 0);
      const currentHighest = (refreshed.highest_tier_reached ?? "member") as TrustTier;

      if (TIER_RANK[computedTier] > TIER_RANK[currentHighest]) {
        // Quality gate: fetch average rating as ratee (helper being rated by requesters)
        const [avgRow] = await db
          .select({ avg: sql<number>`AVG(${ratingsTable.stars})::float8` })
          .from(ratingsTable)
          .where(eq(ratingsTable.ratee_id, helperId));
        const avgRating = (avgRow?.avg != null && !isNaN(avgRow.avg)) ? avgRow.avg : null;

        if (meetsQualityGate(computedTier, avgRating)) {
          // Atomic monotonic advance: SQL CASE converts tier names to numeric rank
          // so the UPDATE only fires when the stored tier is STRICTLY lower than the
          // candidate. Two concurrent completions cannot regress the tier — the one
          // with the lower computed tier will evaluate the WHERE to false and be a
          // safe no-op.
          const candidateRank = TIER_RANK[computedTier];
          await db.execute(sql`
            UPDATE users
            SET highest_tier_reached = ${computedTier}
            WHERE id = ${helperId}
              AND CASE highest_tier_reached
                WHEN 'anchor'   THEN 4
                WHEN 'elite'    THEN 3
                WHEN 'trusted'  THEN 2
                WHEN 'verified' THEN 1
                ELSE 0
              END < ${candidateRank}
          `);
          logger.info(
            { helper_id: helperId, new_tier: computedTier, candidate_rank: candidateRank, avg_rating: avgRating },
            "helper: tier advanced — highest_tier_reached updated atomically"
          );
        } else {
          logger.info(
            { helper_id: helperId, candidate_tier: computedTier, avg_rating: avgRating },
            "helper: tier advancement blocked by quality gate (avg rating < 4.0)"
          );
        }
      }
    }
  } catch (tierErr) {
    // Non-fatal — completion always succeeds regardless of tier advancement errors
    logger.warn({ err: tierErr, helper_id: helperId }, "highest_tier_reached update failed (non-fatal)");
  }

  // Log request completion
  logger.info({ 
    request_id: request.id, 
    helper_id: helperId, 
    payment_type: request.payment_type,
    amount: request.pay_it_forward_amount 
  }, "Request marked as completed");

  // Immediate-pay jobs: record in earnings history ONLY — do NOT credit benevolence_wallet.
  // benevolence_wallet is the goodwill/donation pot (pledges, sponsorships, tips).
  // The real money for immediate jobs arrives via the Stripe Connect transfer below.
  if (request.payment_type === "immediate" && request.pay_it_forward_amount && request.pay_it_forward_amount > 0) {
    await db.insert(transactionsTable).values({
      user_id: helperId,
      request_id: request.id,
      type: "earned",
      amount: request.pay_it_forward_amount,
      description: request.title,
    });
  }

  // Award goodwill point for volunteer missions
  if (request.payment_type === "goodwill") {
    await db.update(usersTable)
      .set({ goodwill_score: sql`${usersTable.goodwill_score} + 1` })
      .where(eq(usersTable.id, helperId));
    await db.insert(transactionsTable).values({
      user_id: helperId,
      request_id: request.id,
      type: "goodwill",
      amount: 0,
      description: request.title,
    });
    logger.info({ helper_id: helperId, request_id: request.id }, "Goodwill point awarded");
  }

  // ── Multi-helper coordination: goodwill credit + real payment split ──────────
  // When co-helpers from request_helpers joined this request, they now get TWO
  // things: a light +1 goodwill credit for showing up, AND (for pay-it-forward
  // requests) a genuine equal share of the pledge itself — not just a $0 credit.
  // Both are fire-and-forget/non-blocking: coordination shouldn't delay or risk
  // the primary completion flow.
  let coHelperIds: number[] = [];
  try {
    const coHelpers = await db
      .select({ helper_id: requestHelpersTable.helper_id })
      .from(requestHelpersTable)
      .where(eq(requestHelpersTable.request_id, request.id));

    if (coHelpers.length > 0) {
      // helper_id is nullable now (request_helpers.helper_id is ON DELETE SET NULL,
      // migration 0070) — drop any co-helper rows whose account was since deleted.
      coHelperIds = coHelpers
        .map(c => c.helper_id)
        .filter((id): id is number => id !== null && id !== helperId);
      if (coHelperIds.length > 0) {
        // Award goodwill credit to each co-helper
        for (const coHelperId of coHelperIds) {
          db.update(usersTable)
            .set({ goodwill_score: sql`${usersTable.goodwill_score} + 1` })
            .where(eq(usersTable.id, coHelperId))
            .catch((err: unknown) => logger.warn({ err, co_helper_id: coHelperId }, "coordination-credit: goodwill update failed (non-fatal)"));
        }
        logger.info({ request_id: request.id, co_helper_count: coHelperIds.length }, "coordination-credit: goodwill credits queued for co-helpers");
      }
    }
  } catch (err) {
    // Never fail the primary completion flow for coordination credits
    logger.warn({ err, request_id: request.id }, "coordination-credit: failed to query co-helpers (non-fatal)");
  }

  // ── Community Pool: front pay-it-forward payment ─────────────────────────
  // For Pay It Forward the pool pays the helper(s) NOW as the second fund
  // in the PIF waterfall (sponsors first, pool second); the requester's
  // later repayment replenishes the pool (handled in the Stripe webhook).
  // The automatic guaranteed-minimum top-up that used to run here for
  // every payment type is retired — see the note below the front.
  try {
    if (await isPoolEnabled()) {
      const pledge = request.pay_it_forward_amount ?? 0;

      if (request.payment_type === "pay_it_forward" && pledge > 0) {
        // Payment splitting: the pledge is divided equally among the primary
        // helper and every co-helper who coordinated on this request, instead
        // of the primary keeping 100% and co-helpers getting a flat goodwill
        // credit. One pool ledger debit still covers the full pledge (the
        // partial-unique-index duplicate guard is unchanged) — payHelpersFromPool
        // just fans the money out across every participant's wallet.
        const participantIds = [helperId, ...coHelperIds];
        const shareAmount = roundMoney(pledge / participantIds.length);
        // Give any leftover cent(s) from rounding to the primary helper so the
        // total paid out exactly equals the pledge.
        const shares = participantIds.map((id, idx) => ({
          helperId: id,
          amount: idx === 0
            ? roundMoney(pledge - shareAmount * (participantIds.length - 1))
            : shareAmount,
        }));

        // PIF waterfall at settlement: sponsors FIRST, pool SECOND.
        // Approved sponsor allocations behind this request settle
        // against their own budget reserves before the pool fronts a
        // cent; the helpers still receive the full pledge. Hub-scoped
        // requests keep the hub-reserve path (sponsor budgets are
        // community-scoped), so legs are only planned for non-hub
        // requests. A sponsor-read failure returns no allocations and
        // the pool fronts the full pledge, exactly as before.
        const frontPlan = request.hub_id == null
          ? planPifFront(pledge, await getApprovedSponsorAllocations(request.id))
          : null;

        const frontOutcome = await payHelpersFromPool({
          entryType: "helper_front",
          requestId: request.id,
          requestTitle: request.title,
          shares,
          communityId: helperBefore?.community_id ?? null,
          hubId: request.hub_id ?? null,
          sponsorLegs: frontPlan?.sponsor_legs.map((leg) => ({ budgetId: leg.budget_id, amount: leg.amount })),
        });
        if (frontOutcome === "paid") {
          await db.insert(paymentTransactionsTable).values({
            request_id: request.id,
            helper_id: helperId,
            requester_id: request.requester_id,
            amount: pledge,
            state: "sponsored",
            payment_type: "pay_it_forward",
            sponsored_by: frontPlan && frontPlan.sponsor_total >= pledge
              ? "government_sponsor"
              : frontPlan && frontPlan.sponsor_total > 0
                ? "sponsor_and_community_pool"
                : "community_pool",
            notes: frontPlan && frontPlan.sponsor_total > 0
              ? `PIF waterfall at completion: sponsors funded $${frontPlan.sponsor_total.toFixed(2)} first${frontPlan.pool_portion > 0 ? `, Community Pool fronted the remaining $${frontPlan.pool_portion.toFixed(2)}` : ""} — requester repayment replenishes the pool`
              : coHelperIds.length > 0
                ? `Community Pool fronted helper payment at completion, split equally across ${participantIds.length} helpers — requester repayment replenishes the pool`
                : "Community Pool fronted helper payment at completion — requester repayment replenishes the pool",
          });
          broadcast({
            type: "pool_front_paid",
            payload: { request_id: request.id, helper_id: helperId, amount: pledge },
          });
          for (const share of shares) {
            const isPrimary = share.helperId === helperId;
            sendPushToUser(share.helperId, {
              title: "💙 Paid by the Community Pool",
              body: isPrimary
                ? `${share.amount.toFixed(2)} was added to your Goodwill Fund right away for: "${request.title}". No waiting.`
                : `You coordinated on "${request.title}" — ${share.amount.toFixed(2)} of the pledge was added to your Goodwill Fund.`,
              requestId: request.id,
              notifType: "wallet" as const,
            }).catch((err) => {
              logger.warn({ err, helper_id: share.helperId, request_id: request.id }, "push: pool-front wallet notification failed — helper still paid");
            });
          }
          logger.info({ request_id: request.id, shares, total: pledge }, "Community pool fronted helper payment (split across participants)");
        }
      }

      // Payment redesign item 1 (adopted 2026-12-30): the automatic
      // guaranteed-minimum pool top-up is RETIRED. Completion pays only
      // secured funds: the requester's confirmed Pay Now payment (handled
      // by the release-gated Stripe transfer below), approved government
      // funding, sponsor-secured Pay It Forward funds, or the PIF pool
      // front above (pool second in the PIF waterfall, repaid by the
      // requester). No new guaranteed_minimum ledger payments are made
      // and no new pool_pending_minimums rows are queued from completion;
      // the locked compensation floor on the request remains the posting
      // floor record, not a promise the pool will fill the gap.
      // Historical guaranteed_minimum ledger rows and already-queued
      // pending minimums are untouched (the backfill worker still drains
      // the legacy queue).

      // Also check completions where a pool payment was queued or declined;
      // the worker remains a periodic safety net.
      maybeAlertLowBalance().catch(err => logger.warn({ err }, "maybeAlertLowBalance: non-critical side effect failed — continuing"));
    }
  } catch (err) {
    // Never block completion on pool payment issues
    logger.error({ err, request_id: request.id, helper_id: helperId }, "Community pool payment step failed");
  }

  // Payout P3 slice 2: the Stripe transfer is release-gated — completion
  // by the helper alone no longer moves external money (see
  // releaseImmediatePayoutIfReleasable above). A release-attempt failure
  // must never fail the completion itself: the completion transition and
  // its ledger side effects are already committed above, and the release
  // is retried by requester confirmation / the auto-release worker. The
  // gate itself fails closed, so a caught error here means money held,
  // never money released without the policy.
  await releaseImmediatePayoutIfReleasable(request).catch((err: unknown) =>
    logger.error({ err, request_id: request.id }, "Deferred payout release attempt failed after completion"));

  const enriched = { ...request, requester_name: null, requester_avatar: null, helper_name: null, distance_miles: null, estimated_duration_min: null };
  broadcastRequestEvent("REQUEST_COMPLETED", "request_updated", enriched);

  // Fire-and-forget leaderboard broadcast (doesn't block response)
  broadcastLeaderboardUpdate(
    helperId,
    helperBefore?.help_count ?? 0,
    helperBefore?.trust_score ?? 0
  ).catch(err => logger.warn({ err }, "broadcastLeaderboardUpdate: non-critical side effect failed — continuing"));


  // Fire receipt email async (non-blocking)
  const [requester] = await db.select({ email: usersTable.email, name: usersTable.name })
    .from(usersTable).where(eq(usersTable.id, request.requester_id)).limit(1).catch(() => [null]);
  if (requester?.email) {
    sendReceipt({
      to: requester.email,
      helperName: helperBefore?.name ?? "Your helper",
      requesterName: requester.name,
      requestTitle: request.title,
      amount: request.payment_type === "immediate" ? (request.pay_it_forward_amount ?? undefined) : undefined,
      paymentType: request.payment_type,
      completedAt: new Date(),
    }).catch(err => logger.warn({ err }, "sendReceipt: non-critical side effect failed — continuing"));
  }

  // The completion prompt includes participant identities and stays private to
  // the requester who can write a thank-you for this completed request.
  sendToUser(request.requester_id, {
    type: "new_gratitude_prompt",
    payload: {
      request_id: request.id,
      request_title: request.title,
      helper_name: helperBefore?.name ?? null,
    },
  });

  return res.json(toParticipantRequest(enriched, "helper"));
});


// ── POST /requests/:id/confirm-completion ─────────────────────────────────────
// Payout P3 release machine, slice 1: the requester confirms the helper's
// completion. The adopted release policy (lib/payout-release-policy)
// releases a payout on this confirmation — with a 24h auto-release
// backstop below the silence threshold — and the requester's confirmation
// is also the non-GPS fallback evidence for an unverified arrival verdict.
// Slice 1 recorded the signal (requester_confirmed_at); slice 2 makes
// this endpoint the release trigger for the deferred Stripe transfer
// (see releaseImmediatePayoutIfReleasable). Slice 3 adds the 24h
// auto-release worker for unconfirmed completions (lib/scheduler.ts).
// Requester-only and idempotent: a repeat confirmation returns the row
// unchanged instead of moving the timestamp.
router.post("/requests/:id/confirm-completion", requireAuth, requireApproved, async (req, res) => {
  const pParsed = ClaimRequestParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!pParsed.success) return res.status(400).json({ error: "Invalid request id" });
  const requesterId = req.authenticatedUserId!;
  const requestId = pParsed.data.id;

  const [current] = await db.select().from(requestsTable)
    .where(eq(requestsTable.id, requestId)).limit(1);
  if (!current) return res.status(404).json({ error: "Request not found" });
  if (current.requester_id !== requesterId) {
    return res.status(403).json({ error: "Only the requester can confirm completion" });
  }
  if (current.status !== "completed") {
    return res.status(409).json({ error: "Completion can only be confirmed after the helper completes the request" });
  }
  if (current.requester_confirmed_at) {
    // Replay protection, verified: the timestamp never moves on a repeat
    // confirmation, but the RELEASE ATTEMPT is replayed. The first
    // confirmation's transfer attempt may have failed (gate read error,
    // Stripe outage) and confirmed rows are excluded from the
    // auto-release worker's unconfirmed scan — without this replay the
    // payout could be held forever with no remaining trigger. The
    // attempt is safe to repeat: the policy is re-evaluated and the
    // transfer is idempotent via its payout_operations key/tranches.
    await releaseImmediatePayoutIfReleasable(current).catch((err: unknown) =>
      logger.error({ err, request_id: requestId }, "Deferred payout release attempt failed on repeat confirmation"));
    return res.json({ ...toParticipantRequest({ ...current }, "requester"), idempotent_replay: true });
  }

  const [updated] = await db.update(requestsTable)
    .set({ requester_confirmed_at: new Date(), updated_at: new Date() })
    .where(and(
      eq(requestsTable.id, requestId),
      eq(requestsTable.requester_id, requesterId),
      eq(requestsTable.status, "completed"),
      isNull(requestsTable.requester_confirmed_at),
    ))
    .returning();
  if (!updated) {
    // Lost a race with a concurrent confirmation — return the stored row.
    const [raced] = await db.select().from(requestsTable)
      .where(eq(requestsTable.id, requestId)).limit(1);
    if (!raced) return res.status(404).json({ error: "Request not found" });
    // Same replay rule as the already-confirmed path above: a raced
    // confirmation still replays the (idempotent) release attempt.
    if (raced.requester_confirmed_at) {
      await releaseImmediatePayoutIfReleasable(raced).catch((err: unknown) =>
        logger.error({ err, request_id: requestId }, "Deferred payout release attempt failed on raced confirmation"));
    }
    return res.json({ ...toParticipantRequest({ ...raced }, "requester"), idempotent_replay: true });
  }

  logger.info({ request_id: requestId, requester_id: requesterId }, "Requester confirmed completion (payout release signal recorded)");
  // Payout P3 slice 2: confirmation is the release trigger — attempt the
  // deferred Stripe transfer now (policy re-evaluated inside; an open
  // dispute still holds it). Failures are non-fatal to the confirmation:
  // the transfer attempt enqueues its own retry, and a repeat confirmation
  // replays this attempt safely (idempotent payout operation).
  await releaseImmediatePayoutIfReleasable(updated).catch((err: unknown) =>
    logger.error({ err, request_id: requestId }, "Deferred payout release attempt failed after confirmation"));
  return res.json(toParticipantRequest({ ...updated }, "requester"));
});


// ── POST /requests/:id/rate ────────────────────────────────────────────────────
// RatingModal.tsx has called this endpoint since it was built; no route ever
// existed in the server layer so every real submission was a silent 404.
//
// Design decisions (matching the patch spec):
// - requireAuth only (no requireApproved): leaving a rating about a past job is
//   an opinion, not a money-moving action. Suspended accounts may still rate.
// - Only allowed once the request status is "completed" (exact string used by /complete).
// - role/ratee derived server-side from request.requester_id/helper_id — never
//   trusted from the client body. The frontend's `role` prop is display copy only.
// - Duplicate submissions hit ratingsTable's unique(request_id, rater_id) constraint
//   and return the exact error string the frontend already special-cases.
const RateRequestBody = z.object({
  stars: z.number().int().min(1).max(5),
  review: z.string().max(500).trim().optional(),
});

router.post("/requests/:id/rate", requireAuth, requireApproved, async (req, res) => {
  const pParsed = ClaimRequestParams.safeParse({ id: parseInt(String(req.params.id)) });
  if (!pParsed.success) return res.status(400).json({ error: "Invalid request id" });

  const bParsed = RateRequestBody.safeParse(req.body);
  if (!bParsed.success) {
    return res.status(400).json({ error: "Invalid rating", details: bParsed.error?.issues });
  }

  const raterId = req.authenticatedUserId!;
  const requestId = pParsed.data.id;

  const [request] = await db.select().from(requestsTable)
    .where(eq(requestsTable.id, requestId)).limit(1);
  if (!request) return res.status(404).json({ error: "Request not found" });

  if (request.status !== "completed") {
    return res.status(400).json({ error: "You can only rate a request after it's completed" });
  }

  let role: "requester" | "helper";
  let rateeId: number;
  if (request.requester_id === raterId) {
    role = "requester";
    if (!request.helper_id) {
      return res.status(400).json({ error: "This request has no helper to rate yet" });
    }
    rateeId = request.helper_id;
  } else if (request.helper_id === raterId) {
    role = "helper";
    rateeId = request.requester_id;
  } else {
    return res.status(403).json({ error: "You weren't part of this request" });
  }

  try {
    await db.insert(ratingsTable).values({
      request_id: requestId,
      rater_id: raterId,
      ratee_id: rateeId,
      stars: bParsed.data.stars,
      review: bParsed.data.review ?? null,
      role,
    });
  } catch (err: unknown) {
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "23505") {
      return res.status(409).json({ error: "You have already rated this request" });
    }
    logger.error({ err, request_id: requestId, rater_id: raterId }, "rating: insert failed");
    return res.status(500).json({ error: "Failed to submit rating" });
  }

  // ── Trust-score adjustment from star rating ───────────────────────────────
  // When the REQUESTER rates the HELPER (role="requester"), apply a small
  // trust_score nudge to the helper based on stars received.
  // Ratings push the score past the participation cap (80) up to 100 —
  // quality signal is the only path to the upper tier thresholds (90/95/97).
  //
  // Mapping: 5⭐→+2, 4⭐→+1, 3⭐→0, 2⭐→-1, 1⭐→-2
  // Clamped to [1, 100]. Only applied to verified helpers (is_helper=true).
  //
  // INVERSE direction: when the HELPER rates the REQUESTER (role="helper"),
  // adjust goodwill_score instead of trust_score. Goodwill score governs
  // pledge accountability, not the helper tier ladder.
  if (role === "requester") {
    const stars = bParsed.data.stars;
    const adjustment = stars >= 5 ? 2 : stars === 4 ? 1 : stars === 3 ? 0 : stars === 2 ? -1 : -2;
    if (adjustment !== 0) {
      await db.update(usersTable)
        .set({ trust_score: sql`LEAST(100, GREATEST(1, COALESCE(${usersTable.trust_score}, 5) + ${adjustment}))` })
        .where(and(eq(usersTable.id, rateeId), eq(usersTable.is_helper, true)))
        .catch((err) => {
          logger.warn({ err, ratee_id: rateeId, stars }, "rating: trust_score adjustment failed (non-fatal)");
        });
    }
  } else if (role === "helper") {
    // Helper rated the requester: adjust goodwill_score
    const stars = bParsed.data.stars;
    const adjustment = stars >= 4 ? 1 : stars === 3 ? 0 : -1;
    if (adjustment !== 0) {
      await db.update(usersTable)
        .set({ goodwill_score: sql`LEAST(200, GREATEST(0, COALESCE(${usersTable.goodwill_score}, 100) + ${adjustment}))` })
        .where(eq(usersTable.id, rateeId))
        .catch((err) => {
          logger.warn({ err, ratee_id: rateeId, stars }, "rating: goodwill_score adjustment failed (non-fatal)");
        });
    }
  }

  logger.info({ request_id: requestId, rater_id: raterId, ratee_id: rateeId, role, stars: bParsed.data.stars }, "rating: submitted");
  return res.json({ success: true });
});


// ── POST /requests/:id/tip — RETIRED (410 Gone) ───────────────────────────────
// This endpoint previously credited an arbitrary client-supplied tip_amount
// directly to a helper's benevolence_wallet with no Stripe payment verification.
// That is a money-security hole: any authenticated user could inflate a helper's
// wallet balance by any amount simply by calling this route.
//
// Tips now flow through the existing pledge/Stripe path:
//   - Immediate tippers: create a Stripe PaymentIntent (POST /payments/create-intent)
//     and confirm via the StripePaymentModal; the webhook handler credits the wallet.
//   - PIF requesters: the standard Niakofa pledge flow (POST /users/:id/pledge).
//
// Returning 410 (not 404) signals to clients that the endpoint existed but was
// intentionally removed — callers should update rather than retry.
// ── POST /requests/:id/tip-wallet — tip a helper from your wallet balance ─────
router.post("/requests/:id/tip-wallet", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(String(req.params.id));
  const callerId  = req.authenticatedUserId!;
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  // Retry safety: a wallet tip moves balance with no natural state guard, so
  // an unkeyed client retry after a timeout would debit/credit twice. Clients
  // may send an Idempotency-Key (same contract as /complete); the key is
  // stored on the tip ledger rows, whose (user_id, idempotency_key) unique
  // index backstops concurrent duplicates.
  const tipOperationKey = String(req.header("Idempotency-Key") ?? "").trim();
  if (!isValidTipOperationKey(tipOperationKey)) {
    return res.status(400).json({ error: "Idempotency-Key must be 128 characters or fewer." });
  }

  const tipParsed = TipWalletBody.safeParse(req.body);
  if (!tipParsed.success) {
    return res.status(400).json({ error: "tip_amount_cents must be a whole number of cents between 50 (¢) and 10 000 (= $100)" });
  }
  const { tip_amount_cents } = tipParsed.data;

  if (tipOperationKey) {
    const [storedTip] = await db
      .select({ request_id: transactionsTable.request_id, amount: transactionsTable.amount })
      .from(transactionsTable)
      .where(and(
        eq(transactionsTable.user_id, callerId),
        eq(transactionsTable.type, "tip_sent"),
        eq(transactionsTable.idempotency_key, tipOperationKey),
      ))
      .limit(1);
    const decision = classifyTipKeyReuse(storedTip, requestId, tip_amount_cents);
    if (decision === "replay") {
      return res.json({ ok: true, tip_amount_cents, request_id: requestId, idempotent_replay: true });
    }
    if (decision === "conflict") {
      return res.status(409).json({ error: "This tip key was already used for another tip." });
    }
  }

  const [request] = await db.select({
    requester_id: requestsTable.requester_id,
    helper_id:    requestsTable.helper_id,
    status:       requestsTable.status,
  }).from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.requester_id !== callerId) return res.status(403).json({ error: "Only the requester may tip the helper" });
  if (!request.helper_id)  return res.status(409).json({ error: "No helper assigned to this request" });
  if (!["completed","arrived"].includes(request.status)) {
    return res.status(409).json({ error: "Tips are only allowed after the helper has arrived or the request is complete" });
  }

  // A tip is voluntary new contact (money + realtime frame naming the
  // tipper), not owed helper pay, so a blocked pair must not use it to
  // reach each other. Lookup failure throws, failing closed before any
  // wallet movement.
  if (await isBlockedBetween(callerId, request.helper_id)) {
    return res.status(403).json({ error: "Messaging is blocked between these accounts." });
  }

  const tipDollars = tip_amount_cents / 100;

  let txFailed = false;
  await db.transaction(async tx => {
    // Row lock: without it, concurrent tips each read the same balance,
    // both pass the check, and overdraw the wallet (cashout locks the same
    // row for the same reason).
    const locked = await tx.execute(
      sql`SELECT benevolence_wallet AS wallet FROM users WHERE id = ${callerId} FOR UPDATE`
    ) as unknown as Array<{ wallet: number | null }> | { rows?: Array<{ wallet: number | null }> };
    const requesterRow = Array.isArray(locked) ? locked[0] : locked?.rows?.[0];
    if (!requesterRow) throw Object.assign(new Error("User not found"), { status: 404 });
    if ((requesterRow.wallet ?? 0) < tipDollars) {
      throw Object.assign(new Error("Insufficient balance"), { code: "insufficient_balance", status: 402 });
    }

    await tx.update(usersTable)
      .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} - ${tipDollars}` })
      .where(eq(usersTable.id, callerId));

    await tx.update(usersTable)
      .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} + ${tipDollars}` })
      .where(eq(usersTable.id, request.helper_id!));

    await tx.insert(transactionsTable).values([
      { user_id: callerId,           type: "tip_sent",     amount: -tipDollars, description: `Tip to helper for request #${requestId}`, request_id: requestId, idempotency_key: tipOperationKey || null },
      { user_id: request.helper_id!, type: "tip_received", amount:  tipDollars, description: `Tip from requester for request #${requestId}`, request_id: requestId, idempotency_key: tipOperationKey || null },
    ]);
  }).catch((err: Error & { code?: string; status?: number; cause?: { code?: string } }) => {
    if (err.code === "insufficient_balance") {
      txFailed = true;
      return res.status(402).json({ error: err.message, code: err.code });
    }
    // A concurrent duplicate with the same key lost the unique-index race:
    // the winning transaction already moved the money, so answer as a replay
    // instead of surfacing a 500 the client would retry into a second tip.
    const pgCode = err.code ?? err.cause?.code;
    if (tipOperationKey && (pgCode === "23505" || err.message.includes("transactions_user_id_idempotency_key_idx"))) {
      txFailed = true;
      return res.json({ ok: true, tip_amount_cents, request_id: requestId, idempotent_replay: true });
    }
    throw err;
  });

  // If the transaction failed (insufficient balance), the response was already
  // sent inside .catch — do not fall through to sendToUser or res.json.
  if (txFailed) return;

  sendToUser(request.helper_id, {
    type: "payment_completed",
    payload: { tip_amount_cents, request_id: requestId, from_user_id: callerId },
  });

  return res.json({ ok: true, tip_amount_cents, request_id: requestId });
});

router.post("/requests/:id/tip", (_req, res) => {
  return res.status(410).json({
    error:
      "POST /requests/:id/tip has been retired. Tips are now processed through " +
      "the Stripe payment flow (POST /payments/create-intent) or the standard " +
      "pledge path (POST /users/:id/pledge). See API changelog for migration guidance.",
    code: "endpoint_retired",
  });
});

// ── Help Chains ──────────────────────────────────────────────────────────────

// POST /requests/:id/helpers/join — join the help chain for a request
// requireApproved: only community-approved users may join help chains.
// Unapproved accounts cannot perform help-chain mutations (same gate as /claim).
router.post("/requests/:id/helpers/join", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(req.params.id as string);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });
  const r = req as typeof req & { authenticatedUserId: number };
  const helperId = r.authenticatedUserId;

  const [request] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.status !== "claimed" && request.status !== "en_route" && request.status !== "arrived") {
    return res.status(409).json({ error: "Request must be claimed before joining the chain" });
  }
  if (isHeldRequestModeration(request)) return res.status(409).json({ error: "This request is not available." });
  if (request.requester_id === helperId) return res.status(409).json({ error: "Requester cannot join the help chain" });
  if (request.helper_id === helperId) return res.status(409).json({ error: "Primary helper is already on this request" });
  // Same block bar as claiming: joining the chain grants participant
  // contact and matched location access alongside the primary helper.
  if (await isBlockedBetween(helperId, request.requester_id)) {
    return res.status(403).json({ error: "This request is not available." });
  }

  // Sensitive categories: joining the help chain puts this helper on the
  // request alongside the primary — same vulnerable-person exposure as
  // claiming, so the same Verified-tier + identity/background gate applies.
  // (Previously join checked only approval, bypassing the claim gate.)
  if (isSensitiveCategory(request.category)) {
    const [helperTrust] = await db
      .select({
        trust_score: usersTable.trust_score,
        help_count: usersTable.help_count,
        identity_verified: usersTable.identity_verified,
        background_check_status: usersTable.background_check_status,
      })
      .from(usersTable)
      .where(eq(usersTable.id, helperId))
      .limit(1);
    if (!helperTrust) return res.status(404).json({ error: "Helper not found" });

    const gate = evaluateSensitiveHelperGate(helperTrust);
    if (!gate.allowed) {
      return res.status(403).json({
        error:
          "This request involves care for a vulnerable person (childcare, senior care, or medical), " +
          "so joining its help chain needs the same trust safeguards as claiming it. You still need to: " +
          gate.missing.join(", and ") + ". " +
          "Thank you for keeping our most vulnerable neighbors safe.",
        sensitive_category: request.category,
        required_tier: "verified",
        current_tier: gate.tier,
        identity_cleared: gate.identity_cleared,
      });
    }
  }

  // Upsert — if already in chain, return 200 silently
  const existing = await db.select().from(requestHelpersTable)
    .where(and(eq(requestHelpersTable.request_id, requestId), eq(requestHelpersTable.helper_id, helperId)))
    .limit(1);
  if (existing.length > 0) return res.json({ ok: true, already_member: true });

  if (!(await requesterStandingAllowsMatch(request.requester_id))) {
    return res.status(403).json({ error: "This request is not available." });
  }

  const [row] = await db.insert(requestHelpersTable)
    .values({ request_id: requestId, helper_id: helperId })
    .returning();

  // Notify requester and primary helper
  sendToRequestParticipants(request.requester_id, request.helper_id, {
    type: "help_chain_joined",
    payload: { request_id: requestId, helper_id: helperId },
  });

  return res.status(201).json(row);
});

// DELETE /requests/:id/helpers/leave — leave the help chain
// requireApproved: symmetric with join — leaving is a help-chain mutation.
router.delete("/requests/:id/helpers/leave", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(req.params.id as string);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });
  const r = req as typeof req & { authenticatedUserId: number };
  const helperId = r.authenticatedUserId;

  // Only an actual membership removal is a leave: a caller who was never
  // in this chain (or already left) gets an idempotent ok, but no
  // help_chain_left frame is sent to the participants — otherwise any
  // approved account could spam false leave notices for arbitrary
  // requests without ever joining them.
  const deleted = await db.delete(requestHelpersTable)
    .where(and(eq(requestHelpersTable.request_id, requestId), eq(requestHelpersTable.helper_id, helperId)))
    .returning({ id: requestHelpersTable.id });
  const wasMember = helpChainLeaveRemovedMembership(deleted);

  if (wasMember) {
    const [request] = await db.select({ requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id })
      .from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
    if (request) {
      sendToRequestParticipants(request.requester_id, request.helper_id, {
        type: "help_chain_left",
        payload: { request_id: requestId, helper_id: helperId },
      });
    }
  }

  return res.json({ ok: true, was_member: wasMember });
});

// ── Admin: Pledge write-off ───────────────────────────────────────────────────
// PATCH /admin/requests/:id/pledge-status
// Marks a pledge as forgiven or written_off so stale unpaid pledges no longer
// drag down the pool runway number (outstanding_pif_total). Only admins can
// call this — it is an explicit write-off decision, not something the system
// does automatically. Write-offs after ~12-18 months of non-payment are the
// recommended threshold (see CLAUDE.md "Known product gaps").
router.patch("/admin/requests/:id/pledge-status", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const adminId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });

  const { pledge_status, reason } = req.body as { pledge_status?: string; reason?: string };
  if (pledge_status !== "active" && pledge_status !== "forgiven" && pledge_status !== "written_off" && pledge_status !== "defaulted") {
    return res.status(400).json({ error: "pledge_status must be 'active', 'forgiven', 'written_off', or 'defaulted'." });
  }

  const result = await db.transaction(async (tx) => {
    // Update the pledge status on the request row
    const [updated] = await tx
      .update(requestsTable)
      .set({ pledge_status } as Record<string, unknown>)
      .where(eq(requestsTable.id, requestId))
      .returning();

    if (!updated) return null;

    // When forgiving or writing off, cancel all pending scheduled payments for this
    // request so the reminder worker stops chasing them and the UI clears them.
    if (pledge_status === "forgiven" || pledge_status === "written_off") {
      await tx
        .update(scheduledPaymentsTable)
        .set({ status: "cancelled" })
        .where(
          and(
            eq(scheduledPaymentsTable.request_id, requestId),
            eq(scheduledPaymentsTable.status, "pending")
          )
        );
    }

    return updated;
  });

  if (!result) return res.status(404).json({ error: "Request not found." });

  const actionLabel = pledge_status === "written_off" ? "wrote off"
    : pledge_status === "forgiven" ? "forgave"
    : pledge_status === "defaulted" ? "defaulted"
    : "restored";

  logger.info(
    {
      request_id: requestId,
      pledge_status,
      admin_id: adminId,
      pledge_amount: result.pledge_amount,
      pledge_paid: result.pledge_paid,
      reason: reason ?? null,
    },
    `Admin ${actionLabel} pledge${reason ? ` — reason: ${reason}` : ""}`,
  );
  return res.json(result);
});

// ── Admin: Flagged requests moderation queue ──────────────────────────────────
// GET /admin/requests/flagged — list 'pending' (soft-flagged, live) and
// 'held' (severe match, hidden from helpers) requests. Admins approve or
// reject them here; approving a held open request dispatches it.
router.get("/admin/requests/flagged", requireAuth, requireAdmin(), adminLimiter, async (_req, res) => {
  const flagged = await db
    .select({
      id: requestsTable.id,
      title: requestsTable.title,
      description: requestsTable.description,
      category: requestsTable.category,
      urgency: requestsTable.urgency,
      status: requestsTable.status,
      moderation_status: requestsTable.moderation_status,
      moderation_reason: requestsTable.moderation_reason,
      requester_id: requestsTable.requester_id,
      requester_name: usersTable.name,
      requester_email: usersTable.email,
      created_at: requestsTable.created_at,
    })
    .from(requestsTable)
    .leftJoin(usersTable, eq(usersTable.id, requestsTable.requester_id))
    .where(or(
      inArray(requestsTable.moderation_status, ["pending", "held"]),
      and(
        eq(requestsTable.moderation_status, "approved"),
        isNotNull(requestsTable.moderation_reason),
      ),
    ))
    .orderBy(requestsTable.created_at);

  return res.json(flagged);
});

// POST /admin/requests/:id/moderate — approve or reject a flagged request
// action: 'approve' → set moderation_status='approved' (request stays live)
// action: 'reject'  → set moderation_status='rejected' + cancel the request
  // Also accepts live-flagged rows (approved with a retained reason).
router.post("/admin/requests/:id/moderate", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const adminId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });

  const { action } = req.body as { action?: "approve" | "reject" };
  if (action !== "approve" && action !== "reject") {
    return res.status(400).json({ error: "action must be 'approve' or 'reject'." });
  }

  // Approve: mark moderation cleared, request stays in its current status.
  // Reject:  cancel the request AND mark moderation rejected — BUT only when
  //          the request is still in a cancellable state (open or pending_owner_approval).
  //          A request that was claimed/completed before moderation review must NOT
  //          be silently cancelled — that would break the lifecycle and helper payment.
  //          Admins should use pledge-status write-off for completed-but-problematic rows.
  let updatePayload: Record<string, unknown>;
  if (action === "approve") {
    updatePayload = { moderation_status: "approved", moderation_reason: null };
  } else {
    updatePayload = { moderation_status: "rejected", status: "cancelled", cancelled_at: new Date() };
  }

  // WHERE clause:
  //   - moderation_status in ('pending','held') (no re-moderation of reviewed rows)
  //   - For reject: also restrict to open/pending_owner_approval (cannot cancel completed work)
  const whereClause =
    action === "approve"
      ? and(eq(requestsTable.id, requestId), or(
          inArray(requestsTable.moderation_status, ["pending", "held"]),
          and(eq(requestsTable.moderation_status, "approved"), isNotNull(requestsTable.moderation_reason)),
        ))
      : and(
          eq(requestsTable.id, requestId),
          or(
            inArray(requestsTable.moderation_status, ["pending", "held"]),
            and(eq(requestsTable.moderation_status, "approved"), isNotNull(requestsTable.moderation_reason)),
          ),
          inArray(requestsTable.status, ["open", "pending_owner_approval", "pending_payment"]),
        );

  const [prior] = await db
    .select({ moderation_status: requestsTable.moderation_status, moderation_reason: requestsTable.moderation_reason })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);
  const wasHeld = prior ? isHeldRequestModeration(prior) : false;

  const [updated] = await db
    .update(requestsTable)
    .set(updatePayload)
    .where(whereClause)
    .returning();

  if (!updated) {
    // Distinguish: already completed vs. not found vs. wrong moderation state
    const [check] = await db
      .select({
        status: requestsTable.status,
        moderation_status: requestsTable.moderation_status,
        moderation_reason: requestsTable.moderation_reason,
      })
      .from(requestsTable)
      .where(eq(requestsTable.id, requestId))
      .limit(1);
    if (!check) return res.status(404).json({ error: "Request not found." });
    if (check.moderation_status !== "pending" && check.moderation_status !== "held"
      && !(check.moderation_status === "approved" && check.moderation_reason !== null)) {
      return res.status(409).json({ error: "Request is not in pending moderation state.", moderation_status: check.moderation_status });
    }
    // reject attempted on a claimed/completed request
    return res.status(409).json({
      error:
        "Cannot cancel this request — it has already been claimed or completed. " +
        "Use the pledge write-off endpoint (PATCH /admin/requests/:id/pledge-status) " +
        "to handle already-completed problematic requests.",
      status: check.status,
    });
  }

  await recordContentModerationEvent({
    contentType: "request",
    contentId: requestId,
    actorUserId: adminId,
    decision: action === "approve" ? "approved" : "rejected",
    reason: action === "approve" ? "admin_review_approved" : "admin_review_rejected",
    source: "admin",
  });
  logger.info(
    { request_id: requestId, action, admin_id: adminId },
    `Admin ${action === "approve" ? "approved" : "rejected"} flagged request`,
  );
  // A held request was never dispatched; approving it while open sends it
  // to helpers now (same broadcast + nearby push as creation).
  if (action === "approve" && wasHeld && updated.status === "open") {
    broadcastRequestEvent("REQUEST_CREATED", "new_request", {
      ...updated, requester_name: null, requester_avatar: null, helper_name: null,
      distance_miles: null, estimated_duration_min: null,
    });
    const alert = nearbyRequestAlert(updated);
    sendPushToNearbyHelpers(updated.lat, updated.lng, alert.radiusMiles, alert.payload)
      .catch((err) => logger.warn({ err, requestId }, "push: nearby delivery failed after moderation approval"));
  }
  return res.json(updated);
});

// ── Self-service pledge repayment ─────────────────────────────────────────────
// POST /requests/:id/pledge-repay
//
// Any authenticated requester can record a partial or full repayment against
// their Pay It Forward pledge. Making ANY repayment immediately reinstates a
// defaulted pledge back to 'active', restoring the user's ability to post new
// PIF requests without waiting for an admin action.
//
// Repayments are manually initiated. The existing two-year overdue and
// trust-score lifecycle remains in effect; the full balance stays tracked
// until the pledge is fully repaid.
//
// Rules:
//   - Only the original requester can submit a repayment
//   - Only on active or defaulted pledges (forgiven/written_off are closed)
//   - Amount must be > 0 and ≤ outstanding balance
//   - Funds are debited from the user's benevolence_wallet (funded via Stripe
//     webhook) — no raw client-supplied amount is credited without verification.
//     This closes the same class of fraud that /requests/:id/tip had: crediting
//     an arbitrary client-supplied amount with no Stripe payment verification.
//   - Ledger entry recorded for audit trail
//   - 'defaulted' status flips back to 'active' on any repayment
//   - Full repayment flips status to 'repaid' (pledge completed)
router.post("/requests/:id/pledge-repay", requireAuth, async (req, res) => {
  const requesterId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });
  const idempotencyKey = String(req.header("Idempotency-Key") ?? "").trim();
  if (idempotencyKey.length > 128) return res.status(400).json({ error: "Idempotency-Key must be 128 characters or fewer." });

  const { amount } = req.body as { amount?: unknown };
  const amountNum = typeof amount === "number" ? amount : parseFloat(String(amount ?? ""));
  if (!amountNum || isNaN(amountNum) || amountNum <= 0) {
    return res.status(400).json({ error: "amount must be a positive number" });
  }
  if (!isExactCentAmount(amountNum)) {
    return res.status(400).json({ error: "amount must be a whole number of cents" });
  }

  // Check the durable ledger before validating the current pledge state. A
  // successful full repayment changes the pledge to `repaid`; a replay of
  // that same operation must still return success rather than a misleading
  // "already resolved" conflict. The stored row only proves a replay when
  // it is a pledge_repayment for THIS request at THIS amount — a key spent
  // on a different request, a different amount, or another endpoint's
  // ledger row (wallet tips share the key space) is a conflict, never a
  // false "already recorded" success.
  if (idempotencyKey) {
    const [priorTransaction] = await db
      .select({
        amount: transactionsTable.amount,
        request_id: transactionsTable.request_id,
        type: transactionsTable.type,
      })
      .from(transactionsTable)
      .where(and(
        eq(transactionsTable.user_id, requesterId),
        eq(transactionsTable.idempotency_key, idempotencyKey),
      ))
      .limit(1);
    const decision = classifyPledgeRepayKeyReuse(
      priorTransaction,
      requestId,
      Math.round(amountNum * 100),
    );
    if (decision === "conflict") {
      return res.status(409).json({ error: "Idempotency-Key already used for a different repayment." });
    }
    if (decision === "replay") {
      const [currentRequest] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
      return res.status(200).json({
        success: true,
        amount_paid: Math.abs(priorTransaction!.amount),
        new_pledge_paid: currentRequest?.pledge_paid ?? null,
        pledge_status: currentRequest?.pledge_status ?? "repaid",
        message: "Repayment already recorded.",
      });
    }
  }

  const [request] = await db
    .select()
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.requester_id !== requesterId) return res.status(403).json({ error: "Forbidden" });
  if (request.pledge_status !== "defaulted" && request.pledge_status !== "active") {
    return res.status(409).json({ error: "This pledge is already resolved." });
  }
  if (!request.pledge_amount || request.pledge_amount <= 0) {
    return res.status(400).json({ error: "No outstanding pledge on this request." });
  }

  const outstanding = (request.pledge_amount ?? 0) - (request.pledge_paid ?? 0);
  if (outstanding <= 0) {
    return res.status(409).json({ error: "This pledge is already fully paid." });
  }
  // Cap repayment at the outstanding balance — no overpayment
  const safeAmount = Math.min(amountNum, outstanding);

  // Atomic SQL increment — avoids lost-update race when two repayments hit concurrently.
  // Status is computed inside the DB from the post-update pledge_paid value, never from
  // stale application-layer reads.  RETURNING captures what was actually written.
  //
  // SECURITY: the repayment amount is debited from the user's benevolence_wallet,
  // which is only credited by the Stripe webhook handler. This ensures every
  // pledge_repayment is backed by real Stripe-verified funds — not a raw
  // client-supplied number. Same pattern as /requests/:id/tip-wallet.
  let updated: { pledge_paid: number | null; pledge_status: string | null; pledge_amount: number | null } | undefined;
  let priorPledgeStatus: string | null = request.pledge_status;
  try {
    const txResult = await db.transaction(async (tx) => {
      // Reserve the operation before touching the wallet. The unique index
      // makes concurrent retries collapse to one ledger debit.
      if (idempotencyKey) {
        const [reserved] = await tx.insert(transactionsTable).values({
          user_id: requesterId,
          type: "pledge_repayment",
          amount: -safeAmount,
          description: `Pledge repayment for request #${requestId}`,
          request_id: requestId,
          idempotency_key: idempotencyKey,
        }).onConflictDoNothing({
          target: [transactionsTable.user_id, transactionsTable.idempotency_key],
        }).returning({ id: transactionsTable.id });
        if (!reserved) throw Object.assign(new Error("already_processed"), { status: 200 });
      }
      // Lock the pledge row and capture its status before this repayment
      // transitions it. The trust boost below is only for reinstating a
      // defaulted pledge (or fully repaying): without the prior status,
      // every partial repayment on an already-active pledge earned +2, so
      // splitting one repayment into many tiny payments farmed trust_score
      // to the 100 cap.
      const [lockedRequest] = await tx
        .select({ pledge_status: requestsTable.pledge_status })
        .from(requestsTable)
        .where(and(
          eq(requestsTable.id, requestId),
          eq(requestsTable.requester_id, requesterId),
        ))
        .limit(1)
        .for("update");
      const lockedPriorPledgeStatus = lockedRequest?.pledge_status ?? request.pledge_status;

      // Verify the user has sufficient wallet balance (funded via Stripe webhook)
      const [requesterRow] = await tx.select({ wallet: usersTable.benevolence_wallet })
        .from(usersTable).where(eq(usersTable.id, requesterId)).limit(1);
      if (!requesterRow) throw Object.assign(new Error("User not found"), { status: 404 });
      if ((requesterRow.wallet ?? 0) < safeAmount) {
        throw Object.assign(new Error("Insufficient wallet balance to cover this repayment"), { code: "insufficient_balance", status: 402 });
      }

      // Debit the wallet — atomically, with a guard to prevent going negative
      const debitResult = await tx
        .update(usersTable)
        .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} - ${safeAmount}` })
        .where(
          and(
            eq(usersTable.id, requesterId),
            sql`COALESCE(${usersTable.benevolence_wallet}, 0) >= ${safeAmount}`,
          ),
        )
        .returning({ wallet: usersTable.benevolence_wallet });

      if (!debitResult[0]) {
        throw Object.assign(new Error("Insufficient wallet balance to cover this repayment"), { code: "insufficient_balance", status: 402 });
      }

      const rows = await tx
        .update(requestsTable)
        .set({
          // Increment pledge_paid atomically; cap at pledge_amount to prevent overshoot
          pledge_paid: sql`LEAST(
            COALESCE(${requestsTable.pledge_paid}, 0) + ${safeAmount},
            COALESCE(${requestsTable.pledge_amount}, 0)
          )`,
          // Status transitions computed inside DB from post-update state:
          //   fully paid  → 'repaid'  (NOT 'forgiven' — 'forgiven' is admin charity only)
          //   was defaulted, partially paid → 'active'  (reinstatement on any repayment)
          //   was active, partially paid → unchanged ('active')
          pledge_status: sql<string>`CASE
            WHEN (COALESCE(${requestsTable.pledge_paid}, 0) + ${safeAmount}) >= COALESCE(${requestsTable.pledge_amount}, 0)
              THEN 'repaid'
            WHEN ${requestsTable.pledge_status} = 'defaulted'
              THEN 'active'
            ELSE ${requestsTable.pledge_status}
          END`,
          // Clear any pending hardship — requester has demonstrated intent to pay
          hardship_requested_at: null,
          hardship_note: null,
        } as Record<string, unknown>)
        .where(
          and(
            eq(requestsTable.id, requestId),
            // Guard: only update rows still carrying an outstanding balance
            // (prevents double-credit if the same client fires the request twice)
            sql`COALESCE(${requestsTable.pledge_paid}, 0) < COALESCE(${requestsTable.pledge_amount}, 0)`,
          )
        )
        .returning({
          pledge_paid: requestsTable.pledge_paid,
          pledge_status: requestsTable.pledge_status,
          pledge_amount: requestsTable.pledge_amount,
        });

      if (!rows[0]) {
        // Race: another concurrent repayment already cleared the balance
        throw Object.assign(new Error("already_paid"), { status: 409 });
      }

      const row = rows[0];
      const amountActuallyApplied = Math.min(safeAmount, (row.pledge_amount ?? 0) - ((row.pledge_paid ?? 0) - safeAmount));

      // Record the wallet debit as a transaction for the audit trail.
      if (!idempotencyKey) {
        await tx.insert(transactionsTable).values({
          user_id: requesterId,
          type: "pledge_repayment",
          amount: -safeAmount,
          description: `Pledge repayment for request #${requestId}`,
          request_id: requestId,
        });
      }

       // Preserve the original fund scope from the pool front. Repayments must
       // replenish the same community/hub reserve that funded the request,
       // rather than being reclassified from the requester's current profile.
       const [frontLedger] = await tx
         .select({
           community_id: communityPoolLedgerTable.community_id,
           hub_id: communityPoolLedgerTable.hub_id,
         })
         .from(communityPoolLedgerTable)
         .where(and(
           eq(communityPoolLedgerTable.request_id, requestId),
           eq(communityPoolLedgerTable.entry_type, "helper_front"),
         ))
         .limit(1);
       if (!frontLedger || (frontLedger.community_id == null && frontLedger.hub_id == null)) {
         throw Object.assign(new Error("fund_scope_required"), { status: 409 });
       }

       // Record the repayment in the same pool community/hub for the audit trail.
      await tx.insert(communityPoolLedgerTable).values({
        entry_type: "pledge_repayment",
        amount: amountActuallyApplied > 0 ? amountActuallyApplied : safeAmount,
        request_id: requestId,
        user_id: requesterId,
         community_id: frontLedger.community_id,
         hub_id: frontLedger.hub_id,
        notes: `Self-service repayment — pledge ${row.pledge_status === "repaid" ? "fully paid" : "reinstated from defaulted"}`,
      });

      return { rows, priorPledgeStatus: lockedPriorPledgeStatus };
    });
    [updated] = txResult.rows;
    priorPledgeStatus = txResult.priorPledgeStatus;
  } catch (err) {
    if (err instanceof Error && err.message === "already_processed") {
      // The reservation collided with a stored row carrying this key. It
      // only proves this repayment landed when it is a pledge_repayment
      // for this request at this amount (a concurrent retry); a key spent
      // on anything else is a conflict, and the amount reported is the
      // stored one — never the new attempt's amount, which did not move.
      const [storedRow] = await db
        .select({
          amount: transactionsTable.amount,
          request_id: transactionsTable.request_id,
          type: transactionsTable.type,
        })
        .from(transactionsTable)
        .where(and(
          eq(transactionsTable.user_id, requesterId),
          eq(transactionsTable.idempotency_key, idempotencyKey),
        ))
        .limit(1);
      if (classifyPledgeRepayKeyReuse(storedRow, requestId, Math.round(safeAmount * 100)) === "conflict") {
        return res.status(409).json({ error: "Idempotency-Key already used for a different repayment." });
      }
      const [replayed] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
      return res.status(200).json({
        success: true,
        amount_paid: storedRow ? Math.abs(storedRow.amount) : safeAmount,
        new_pledge_paid: replayed?.pledge_paid ?? request.pledge_paid,
        pledge_status: replayed?.pledge_status ?? request.pledge_status,
        message: "Repayment already recorded.",
      });
    }
    if (err instanceof Error && err.message === "already_paid") {
      return res.status(409).json({ error: "This pledge is already fully paid or resolved." });
    }
    if ((err as Error & { code?: string }).code === "insufficient_balance") {
      return res.status(402).json({ error: (err as Error).message, code: "insufficient_balance" });
    }
    throw err;
  }

  if (!updated) {
    return res.status(409).json({ error: "This pledge is already fully paid or resolved." });
  }

  // 'repaid' = system-closed after full self-service repayment (NOT 'forgiven' — that's admin charity)
  const fullyPaid = updated.pledge_status === "repaid";

  // Reward repayment with a visible trust-score boost so repayment history shows
  // up in trust tiers — not just as protection against the -10 default penalty.
  // +5 on full repayment; +2 only when this repayment reinstates a defaulted
  // pledge to active. A partial repayment on an already-active pledge earns
  // no boost — otherwise splitting a repayment into many tiny payments would
  // farm +2 each time up to the cap.
  // Both are capped at 100; the 80-cap only applies to the completion-volume bump.
  if (fullyPaid) {
    await db
      .update(usersTable)
      .set({ trust_score: sql`LEAST(100, COALESCE(${usersTable.trust_score}, 5) + 5)` })
      .where(eq(usersTable.id, requesterId));
  } else if (priorPledgeStatus === "defaulted" && updated.pledge_status === "active") {
    // Reinstated from defaulted — partial signal, smaller boost
    await db
      .update(usersTable)
      .set({ trust_score: sql`LEAST(100, COALESCE(${usersTable.trust_score}, 5) + 2)` })
      .where(eq(usersTable.id, requesterId));
  }

  logger.info(
    { request_id: requestId, requester_id: requesterId, amount: safeAmount, new_status: updated.pledge_status, fully_paid: fullyPaid },
    "pledge-repay: self-service repayment recorded"
  );

  return res.status(200).json({
    success: true,
    amount_paid: safeAmount,
    new_pledge_paid: updated.pledge_paid,
    pledge_status: updated.pledge_status,
    message: fullyPaid
      ? "Thank you! Your pledge has been fully paid. The community is grateful. 💙"
      : "Thank you! Your pledge is back in good standing. Pay more whenever you're able. 💙",
  });
});

// ── Hardship / Forgiveness Request — requester self-service ──────────────────
// POST /requests/:id/hardship
// Lets a requester proactively say "I can't pay this right now." Creates an
// admin-visible queue item. Replaces the "awkward silent non-payment" model
// with a transparent self-serve forgiveness request.
//
// Rules:
//   - Only the original requester can submit
//   - Only on active or defaulted pledges (forgiven/written_off don't need it)
//   - One submission per request (hardship_requested_at not null = already filed)
router.post("/requests/:id/hardship", requireAuth, requestCreationLimiter, async (req, res) => {
  const requesterId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  const [request] = await db
    .select()
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.requester_id !== requesterId) return res.status(403).json({ error: "Forbidden" });
  if (!request.pledge_amount || request.pledge_amount <= 0) {
    return res.status(400).json({ error: "This request has no outstanding pledge." });
  }
  // Only allow on active or defaulted pledges — not on already-resolved ones
  if (request.pledge_status !== "active" && request.pledge_status !== "defaulted") {
    return res.status(409).json({ error: "This pledge has already been resolved." });
  }
  const alreadyFiled = (request as typeof request & { hardship_requested_at?: string | null }).hardship_requested_at;
  if (alreadyFiled) {
    return res.status(409).json({ error: "A hardship request has already been submitted for this pledge. An admin will review it." });
  }

  const { note } = req.body as { note?: string };
  const safeNote = typeof note === "string" ? note.trim().slice(0, 1000) : null;

  await db
    .update(requestsTable)
    .set({ hardship_requested_at: new Date(), hardship_note: safeNote } as Record<string, unknown>)
    .where(eq(requestsTable.id, requestId));

  logger.info(
    { request_id: requestId, requester_id: requesterId },
    "requester filed hardship request — pending admin review",
  );

  return res.status(200).json({ success: true, message: "Your hardship request has been submitted. No pressure — an admin will review it with care." });
});

// ── Admin: Dismiss (clear) a hardship request without changing pledge_status ──
// DELETE /admin/requests/:id/hardship
// Called when admin reviews but wants to keep the pledge active (no forgiveness
// yet), or just clear a stale queue entry. Clears hardship_requested_at and
// hardship_note so the item no longer appears in the admin queue.
router.delete("/admin/requests/:id/hardship", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const adminId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });

  const [updated] = await db
    .update(requestsTable)
    .set({ hardship_requested_at: null, hardship_note: null } as Record<string, unknown>)
    .where(eq(requestsTable.id, requestId))
    .returning({ id: requestsTable.id, pledge_status: requestsTable.pledge_status });

  if (!updated) return res.status(404).json({ error: "Request not found" });

  logger.info({ request_id: requestId, admin_id: adminId }, "Admin dismissed hardship request (cleared from queue, pledge_status unchanged)");
  return res.json({ success: true });
});

// ── Admin: List pending hardship requests ─────────────────────────────────────
// GET /admin/hardship-requests
router.get("/admin/hardship-requests", requireAuth, requireAdmin(), adminLimiter, async (_req, res) => {
  // FIX (data-loss audit, follow-up): requestsTable.requester_id has no FK
  // constraint at all (nothing enforces it still points to a real user).
  // A completed request's requester could be deleted without ever tripping
  // the active-request block in the account-deletion route (that only
  // checks ACTIVE_REQUEST_STATUSES), leaving requester_id orphaned. The old
  // INNER JOIN then silently dropped that request from this admin queue —
  // a request going missing from view, which is the exact failure mode
  // this whole audit is meant to close. LEFT JOIN keeps the request visible
  // with requester_name/email as null instead of hiding it entirely.
  const rows = await db
    .select({
      id: requestsTable.id,
      title: requestsTable.title,
      pledge_amount: requestsTable.pledge_amount,
      pledge_paid: requestsTable.pledge_paid,
      pledge_status: requestsTable.pledge_status,
      hardship_note: requestsTable.hardship_note,
      hardship_requested_at: requestsTable.hardship_requested_at,
      requester_id: requestsTable.requester_id,
      requester_name: usersTable.name,
      requester_email: usersTable.email,
    })
    .from(requestsTable)
    .leftJoin(usersTable, eq(usersTable.id, requestsTable.requester_id))
    .where(sql`${requestsTable.hardship_requested_at} IS NOT NULL AND ${requestsTable.pledge_status} NOT IN ('forgiven', 'written_off', 'repaid')`)
    .orderBy(requestsTable.hardship_requested_at);

  return res.json(rows);
});

// ── Flexible Repayment Plan ───────────────────────────────────────────────────
// POST /requests/:id/repayment-plan
//
// Creates a structured installment repayment plan for a Pay It Forward pledge.
// Atomically inserts a repayment_plans row + N scheduled_payments rows so the
// reminder worker can nudge the requester at each installment date.
//
// Body: { plan_type, period, total_amount, start_date }
// plan_type:    "installments_2" | "installments_4"
// period:       "days_2" | "weeks_2" | "months_2" | "years_2"
// total_amount: total USD to repay (≤ outstanding balance)
// start_date:   ISO timestamp — first installment date (must be ≥ today)
//
// installment_count is DERIVED from plan_type server-side — the client value
// is intentionally ignored to prevent semantic mismatches.
router.post("/requests/:id/repayment-plan", requireAuth, requestCreationLimiter, async (req, res) => {
  const requesterId = req.authenticatedUserId!;
  const requestId = parseInt(String(req.params.id), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid request id" });

  const { plan_type, period, total_amount, start_date } = req.body as {
    plan_type?: string;
    period?: string;
    total_amount?: number;
    start_date?: string;
  };

  // Canonical lookup tables — single source of truth for both validation and computation
  const PLAN_INSTALLMENT_COUNT: Record<string, number> = {
    installments_2: 2,
    installments_4: 4,
  };
  const PERIOD_DAYS: Record<string, number> = {
    days_2: 2, weeks_2: 14, months_2: 60, years_2: 730,
  };

  if (!plan_type || !(plan_type in PLAN_INSTALLMENT_COUNT)) {
    return res.status(400).json({ error: "plan_type must be 'installments_2' or 'installments_4'" });
  }
  if (!period || !(period in PERIOD_DAYS)) {
    return res.status(400).json({ error: "period must be one of: days_2, weeks_2, months_2, years_2" });
  }
  if (!total_amount || total_amount <= 0 || !isExactCentAmount(total_amount)) {
    return res.status(400).json({ error: "total_amount must be a positive exact-cent amount" });
  }
  if (!start_date) {
    return res.status(400).json({ error: "start_date is required" });
  }

  const startDate = new Date(start_date);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (isNaN(startDate.getTime()) || startDate < today) {
    return res.status(400).json({ error: "start_date must be today or in the future" });
  }

  // Load the request and verify ownership
  const [request] = await db
    .select()
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.requester_id !== requesterId) return res.status(403).json({ error: "Forbidden" });
  if (request.pledge_status !== "active" && request.pledge_status !== "defaulted") {
    return res.status(409).json({ error: "This pledge is already resolved." });
  }

  const outstanding = (request.pledge_amount ?? 0) - (request.pledge_paid ?? 0);
  if (outstanding <= 0) {
    return res.status(409).json({ error: "This pledge is already fully paid." });
  }

  // Authoritative count derived from plan_type — never trust client-supplied value
  const count = PLAN_INSTALLMENT_COUNT[plan_type]!;
  const safeTotal = Math.min(total_amount, outstanding);
  const amountPerInstallment = parseFloat((safeTotal / count).toFixed(2));
  const periodDays = PERIOD_DAYS[period]!;

  /**
   * Installment date formula:
   *   payment_i = startDate + round(i * periodDays / (count - 1))
   *
   * • i = 0         → day 0   (always startDate)
   * • i = count - 1 → day periodDays  (full span covered, not half)
   *
   * Examples:
   *   2 payments / 60 days → day 0, day 60
   *   4 payments / 14 days → day 0, day 5, day 9, day 14
   */
  const installmentDates: Date[] = Array.from({ length: count }, (_, i) => {
    const d = new Date(startDate);
    const offsetDays = count === 1 ? 0 : Math.round((i * periodDays) / (count - 1));
    d.setDate(d.getDate() + offsetDays);
    return d;
  });

  // Dynamic import for repaymentPlansTable (graceful degradation if migration 0058
  // has not yet been applied on older DB instances)
  let repaymentPlansTable: typeof RepaymentPlansTable | undefined;
  try {
    const dbModule = await import("@workspace/db");
    repaymentPlansTable = (dbModule as Record<string, unknown>)["repaymentPlansTable"] as
      typeof RepaymentPlansTable | undefined;
  } catch (error) {
    logHandledFailure("requests.load-repayment-plan-table", error);
  }

  try {
    const result = await db.transaction(async (tx) => {
      let planId: number | undefined;

      // Insert repayment_plans header row when migration 0058 is present
      if (repaymentPlansTable) {
        const [planRow] = await tx.insert(repaymentPlansTable).values({
          user_id: requesterId,
          request_id: requestId,
          plan_type,
          period,
          total_amount: safeTotal,
          installment_count: count,
          amount_per_installment: amountPerInstallment,
          status: "active",
        }).returning({ id: repaymentPlansTable.id });
        planId = planRow?.id;
      }

      // Insert one scheduled_payment per installment
      const payments = await tx.insert(scheduledPaymentsTable).values(
        installmentDates.map((date, i) => ({
          user_id: requesterId,
          request_id: requestId,
          // Last installment absorbs penny rounding so the sum always equals safeTotal
          amount: i === count - 1
            ? parseFloat((safeTotal - amountPerInstallment * (count - 1)).toFixed(2))
            : amountPerInstallment,
          scheduled_date: date,
          status: "pending" as const,
          note: `Installment ${i + 1} of ${count} — ${plan_type} over ${period}`,
          ...(planId ? { plan_id: planId } : {}),
        }))
      ).returning({ id: scheduledPaymentsTable.id });

      return { plan_id: planId, scheduled_payment_ids: payments.map(p => p.id) };
    });

    logger.info(
      { request_id: requestId, requester_id: requesterId, plan_type, period, total: safeTotal, installments: count },
      "repayment-plan: created installment plan"
    );

    return res.status(201).json({
      success: true,
      plan_id: result.plan_id,
      scheduled_payment_ids: result.scheduled_payment_ids,
      total_amount: safeTotal,
      installment_count: count,
      amount_per_installment: amountPerInstallment,
      message: `Your ${count}-payment plan has been created. We'll remind you when each payment is due. 💙`,
    });
  } catch (err) {
    logger.error({ err, request_id: requestId, requester_id: requesterId }, "repayment-plan: failed to create plan");
    return res.status(500).json({ error: "Could not create repayment plan. Please try again." });
  }
});

// GET /requests/:id/helpers — list all chain members with basic profile info
router.get("/requests/:id/helpers", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(req.params.id as string);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  // Only participants (requester or assigned helper) or admins may list helpers
  const callerId = req.authenticatedUserId!;
  const [request] = await db
    .select({ requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);
  if (!request) return res.status(404).json({ error: "Request not found" });

  const isParticipant = request.requester_id === callerId || request.helper_id === callerId;
  const [caller] = await db.select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status }).from(usersTable).where(eq(usersTable.id, callerId)).limit(1);
  if (!isParticipant && !isActiveApprovedAdmin(caller)) {
    return res.status(403).json({ error: "Only participants or admins may view helpers on this request" });
  }

  const members = await db
    .select({
      id: requestHelpersTable.id,
      helper_id: requestHelpersTable.helper_id,
      joined_at: requestHelpersTable.joined_at,
      name: usersTable.name,
      avatar_url: usersTable.avatar_url,
      trust_score: usersTable.trust_score,
    })
    .from(requestHelpersTable)
    .innerJoin(usersTable, eq(usersTable.id, requestHelpersTable.helper_id))
    .where(eq(requestHelpersTable.request_id, requestId))
    .orderBy(requestHelpersTable.joined_at);

  return res.json(isFeatureEnabled("REWARDS") ? members : members.map((m) => ({ ...m, trust_score: null })));
});

// ── Chat Messages ─────────────────────────────────────────────────────────────

// GET /requests/:id/messages — load chat history for a request
// Returns the last 100 messages, newest last.
// Both the requester and the assigned helper can access this.
router.get("/requests/:id/messages", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(String(req.params.id ?? ""), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  const callerId = req.authenticatedUserId!;

  // Verify the caller is a participant or admin
  const [request] = await db
    .select({ requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });

  const isParticipant =
    request.requester_id === callerId ||
    request.helper_id === callerId;

  const [caller] = await db.select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status }).from(usersTable).where(eq(usersTable.id, callerId)).limit(1);
  if (!isParticipant && !isActiveApprovedAdmin(caller)) {
    return res.status(403).json({ error: "Not a participant of this request" });
  }

  // Fetch the NEWEST 100 messages (DESC) then reverse to chronological order for display.
  // This ensures long threads always show the current conversation, not the oldest 100.
  const rows = await db
    .select({
      id: chatMessagesTable.id,
      request_id: chatMessagesTable.request_id,
      sender_id: chatMessagesTable.sender_id,
      content: chatMessagesTable.content,
      moderation_status: chatMessagesTable.moderation_status,
      sent_at: chatMessagesTable.sent_at,
      read_at: chatMessagesTable.read_at,
      sender_name: usersTable.name,
      sender_avatar: usersTable.avatar_url,
    })
    .from(chatMessagesTable)
    .leftJoin(usersTable, eq(usersTable.id, chatMessagesTable.sender_id))
    .where(isActiveApprovedAdmin(caller)
      ? eq(chatMessagesTable.request_id, requestId)
      : and(
          eq(chatMessagesTable.request_id, requestId),
          or(
            eq(chatMessagesTable.moderation_status, "approved"),
            eq(chatMessagesTable.sender_id, callerId),
          ),
        ))
    .orderBy(desc(chatMessagesTable.sent_at))
    .limit(100);

  const messageIds = rows.map((message) => message.id);
  const attachmentRows = messageIds.length > 0
    ? await db
      .select({
        id: requestMessageAttachmentsTable.id,
        message_id: requestMessageAttachmentsTable.message_id,
        attachment_type: requestMessageAttachmentsTable.attachment_type,
        mime_type: requestMessageAttachmentsTable.mime_type,
        byte_size: requestMessageAttachmentsTable.byte_size,
        original_name: requestMessageAttachmentsTable.original_name,
        alt_text: requestMessageAttachmentsTable.alt_text,
        media_asset_id: requestMessageAttachmentsTable.media_asset_id,
        variant_key: mediaAssetsTable.variant_key,
      })
      .from(requestMessageAttachmentsTable)
      .leftJoin(mediaAssetsTable, eq(mediaAssetsTable.id, requestMessageAttachmentsTable.media_asset_id))
      .where(inArray(requestMessageAttachmentsTable.message_id, messageIds))
    : [];
  const attachmentsByMessage = new Map<number, typeof attachmentRows>();
  for (const attachment of attachmentRows) {
    const list = attachmentsByMessage.get(attachment.message_id) ?? [];
    list.push(attachment);
    attachmentsByMessage.set(attachment.message_id, list);
  }

  // Reverse so client receives oldest-first (natural chat order).
  // Normalize to the canonical ChatMessage API shape (body + created_at) so the response
  // matches the OpenAPI spec and what InAppChat.tsx expects from both REST and WS paths.
  const messages = rows.reverse().map(m => ({
    id: String(m.id),
    request_id: m.request_id,
    sender_id: m.sender_id,
    sender_name: m.sender_name,
    sender_avatar: m.sender_avatar,
    body: m.content,
    moderation_status: m.moderation_status,
    created_at: m.sent_at?.toISOString() ?? new Date().toISOString(),
    read: m.read_at != null,
    attachments: (attachmentsByMessage.get(m.id) ?? []).map((attachment) => ({
      id: attachment.id,
      attachment_type: attachment.attachment_type,
      mime_type: attachment.mime_type,
      byte_size: attachment.byte_size,
      original_name: attachment.original_name,
      alt_text: attachment.alt_text,
      media_asset_id: attachment.media_asset_id,
      media_url: `/api/requests/${requestId}/messages/attachments/${attachment.id}`,
    })),
  }));

  return res.json({ messages });
});

// POST /requests/:id/messages/attachments — create a request chat message
// with one validated attachment. This mirrors the Direct message attachment
// flow while keeping the existing request chat table and WS event shape.
router.post("/requests/:id/messages/attachments", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(String(req.params.id ?? ""), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  const callerId = req.authenticatedUserId!;
  const [request] = await db
    .select({
      requester_id: requestsTable.requester_id,
      helper_id: requestsTable.helper_id,
    })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);
  if (!request) return res.status(404).json({ error: "Request not found" });

  const [caller] = await db
    .select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status })
    .from(usersTable)
    .where(eq(usersTable.id, callerId))
    .limit(1);
  const isParticipant = request.requester_id === callerId || request.helper_id === callerId;
  if (!isParticipant && !isActiveApprovedAdmin(caller)) {
    return res.status(403).json({ error: "Not a participant of this request" });
  }
  // A pair matched before either side blocked the other must not keep
  // messaging through the request thread (admin oversight exempt).
  const attachmentCounterpartId = requestChatCounterpartId(callerId, request.requester_id, request.helper_id);
  if (attachmentCounterpartId !== null && await isBlockedBetween(callerId, attachmentCounterpartId)) {
    return res.status(403).json({ error: "Messaging is blocked between these accounts." });
  }

  const decoded = parseRequestAttachment(req.body?.attachment ?? req.body);
  if ("error" in decoded) return res.status(400).json({ error: decoded.error });
  const body = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (body.length > 2_000) return res.status(400).json({ error: "Message content is too long." });
  const moderation = moderatePostText([body, decoded.originalName ?? "", decoded.altText ?? ""].filter(Boolean).join("\n"));
  if (moderation.blocked) {
    await recordContentModerationEvent({
      contentType: "request_message",
      actorUserId: callerId,
      decision: "blocked",
      reason: moderation.reason,
    });
    return res.status(422).json({ error: "This message cannot be accepted.", moderation_status: "blocked" });
  }
  const storedModeration = moderationStorage(moderation);
  if (isMediaPlatformV21Enabled() && !mediaProcessingQueue) {
    return res.status(503).json({
      error: "Media processing is not available. Please try again shortly.",
      error_code: "MEDIA_PROCESSING_UNAVAILABLE",
    });
  }

  const extension = REQUEST_ATTACHMENT_EXTENSIONS[decoded.mimeType] ?? "bin";
  const storageKey = `request-messages/${requestId}/${randomUUID()}.${extension}`;
  let committed = false;

  try {
    await putAsset(storageKey, decoded.buffer, decoded.mimeType);
    const result = await db.transaction(async (tx) => {
      const [saved] = await tx.insert(chatMessagesTable).values({
        request_id: requestId,
        sender_id: callerId,
        content: body || "Sent an attachment",
        moderation_status: storedModeration.moderation_status,
        moderation_reason: storedModeration.moderation_reason,
      }).returning();
      if (!saved) throw new Error("Failed to save message");

      let mediaAssetId: number | null = null;
      let processingJob: { id: number; mediaType: string } | null = null;
      const attachmentType = requestAttachmentType(decoded.mimeType);
      if (isMediaPlatformV21Enabled()) {
        const [asset] = await tx.insert(mediaAssetsTable).values({
          owner_user_id: callerId,
          context_kind: "request",
          context_id: requestId,
          media_type: attachmentType,
          mime_type: decoded.mimeType,
          original_name: decoded.originalName,
          original_key: storageKey,
          byte_size: decoded.buffer.length,
        }).returning({ id: mediaAssetsTable.id });
        mediaAssetId = asset?.id ?? null;
        if (!mediaAssetId) throw new Error("Media asset could not be created.");
        processingJob = { id: mediaAssetId, mediaType: attachmentType };
      }

      const [attachment] = await tx.insert(requestMessageAttachmentsTable).values({
        message_id: saved.id,
        media_asset_id: mediaAssetId,
        storage_key: storageKey,
        attachment_type: "file",
        mime_type: decoded.mimeType,
        byte_size: decoded.buffer.length,
        original_name: decoded.originalName,
        alt_text: decoded.altText,
      }).returning();
      if (!attachment) throw new Error("Attachment could not be saved.");
      return { saved, attachment, mediaAssetId, processingJob };
    });
    committed = true;
    await recordContentModerationEvent({
      contentType: "request_message",
      contentId: result.saved.id,
      actorUserId: callerId,
      decision: moderation.decision,
      reason: storedModeration.moderation_reason,
    });

    if (result.processingJob) {
      try {
        await enqueueMediaAssetProcessing(result.processingJob.id, result.processingJob.mediaType);
      } catch (error) {
        logger.error({ err: error, requestId }, "media-processing: request attachment job could not be published");
        return res.status(503).json({
          error: "Message saved, but media processing is temporarily unavailable. Please refresh shortly.",
          error_code: "MEDIA_PROCESSING_UNAVAILABLE",
        });
      }
    }

    const [sender] = await db
      .select({ name: usersTable.name, avatar_url: usersTable.avatar_url })
      .from(usersTable)
      .where(eq(usersTable.id, callerId))
      .limit(1);
    const messagePayload = {
      id: String(result.saved.id),
      request_id: requestId,
      sender_id: callerId,
      sender_name: sender?.name ?? "Unknown",
      sender_avatar: sender?.avatar_url ?? null,
      body: result.saved.content,
      moderation_status: storedModeration.moderation_status,
      created_at: result.saved.sent_at?.toISOString() ?? new Date().toISOString(),
      attachments: [{
        id: result.attachment.id,
        attachment_type: result.attachment.attachment_type,
        mime_type: result.attachment.mime_type,
        byte_size: result.attachment.byte_size,
        original_name: result.attachment.original_name,
        alt_text: result.attachment.alt_text,
        media_asset_id: result.mediaAssetId,
        media_url: `/api/requests/${requestId}/messages/attachments/${result.attachment.id}`,
      }],
    };
    if (moderation.decision === "held") {
      sendToUser(callerId, {
        type: "chat_message",
        payload: { message: messagePayload, request_id: requestId },
      });
    } else {
      sendToRequestParticipants(request.requester_id, request.helper_id, {
        type: "chat_message",
        payload: { message: messagePayload, request_id: requestId },
      });
    }
    return res.status(201).json({ message: messagePayload });
  } catch (error) {
    if (!committed) await deleteAsset(storageKey);
    throw error;
  }
});

router.get("/requests/:id/messages/attachments/:attachmentId", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(String(req.params.id ?? ""), 10);
  const attachmentId = parseInt(String(req.params.attachmentId ?? ""), 10);
  if (isNaN(requestId) || isNaN(attachmentId)) {
    return res.status(400).json({ error: "Invalid id" });
  }
  const callerId = req.authenticatedUserId!;
  const [row] = await db
    .select({
      storage_key: requestMessageAttachmentsTable.storage_key,
      media_asset_id: requestMessageAttachmentsTable.media_asset_id,
      variant_key: mediaAssetsTable.variant_key,
      media_type: mediaAssetsTable.media_type,
      requester_id: requestsTable.requester_id,
      helper_id: requestsTable.helper_id,
      sender_id: chatMessagesTable.sender_id,
      moderation_status: chatMessagesTable.moderation_status,
    })
    .from(requestMessageAttachmentsTable)
    .innerJoin(chatMessagesTable, eq(chatMessagesTable.id, requestMessageAttachmentsTable.message_id))
    .innerJoin(requestsTable, eq(requestsTable.id, chatMessagesTable.request_id))
    .leftJoin(mediaAssetsTable, eq(mediaAssetsTable.id, requestMessageAttachmentsTable.media_asset_id))
    .where(and(
      eq(requestsTable.id, requestId),
      eq(requestMessageAttachmentsTable.id, attachmentId),
    ))
    .limit(1);
  if (!row) return res.status(404).json({ error: "Attachment not found." });
  const [caller] = await db
    .select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status })
    .from(usersTable)
    .where(eq(usersTable.id, callerId))
    .limit(1);
  if (row.requester_id !== callerId && row.helper_id !== callerId && !isActiveApprovedAdmin(caller)) {
    return res.status(404).json({ error: "Attachment not found." });
  }
  if (row.moderation_status !== "approved" && row.sender_id !== callerId && !isActiveApprovedAdmin(caller)) {
    return res.status(404).json({ error: "Attachment not found." });
  }
  if (row.media_asset_id !== null && row.media_type !== "audio" && !row.variant_key) return res.status(404).json({ error: "Attachment not found." });
  return streamOrRedirectAsset(row.variant_key ?? row.storage_key, res);
});

// POST /requests/:id/safety-ping — passive safety check-in during an active session.
// Called by the SafetyPanel component every 3 minutes so the server can confirm
// that the helper (or requester) is still reachable. Not stored persistently —
// just updates the request's updated_at timestamp and broadcasts to admins.
// Requires the caller to be a participant (requester or helper).
router.post("/requests/:id/safety-ping", requireAuth, async (req, res) => {
  const requestId = parseInt(String(req.params.id ?? ""), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  const callerId = req.authenticatedUserId!;
  const [request] = await db
    .select({ requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id, status: requestsTable.status })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });
  const isParticipant = request.requester_id === callerId || request.helper_id === callerId;
  if (!isParticipant) return res.status(403).json({ error: "Not a participant" });

  // Only meaningful for active statuses
  if (["completed", "cancelled"].includes(request.status)) {
    return res.status(409).json({ error: "Request is already finished" });
  }

  const pingedAt = new Date();

  // SAFETY: this ping is what lets the admin dashboard know a person mid-help-session
  // is still OK. If the DB write fails, we must NOT tell the client "ok: true" — a
  // false success here means the client's SafetyPanel stops retrying while nothing
  // was actually recorded, i.e. a user in danger gets false reassurance. So this is
  // now awaited and its result gates the response, instead of fire-and-forget.
  try {
    await db.update(requestsTable)
      .set({ updated_at: pingedAt })
      .where(eq(requestsTable.id, requestId));
  } catch (err) {
    logger.error({ err, requestId, callerId }, "safety-ping: updated_at write failed — reporting failure to client");
    return res.status(500).json({ error: "Safety ping failed to record. Please retry, or call 911 if this is an emergency." });
  }

  // Broadcast so the admin real-time panel reflects the ping immediately. This is
  // in-process (no network hop) so it cannot fail the way a DB write can, but we
  // still guard it — a broadcast bug must never mask that the ping WAS persisted.
  try {
    broadcast({
      type: "safety_ping",
      payload: { request_id: requestId, user_id: callerId, pinged_at: pingedAt.toISOString() },
    });
  } catch (err) {
    logger.error({ err, requestId, callerId }, "safety-ping: admin broadcast failed after successful DB write");
  }

  return res.json({ ok: true, pinged_at: pingedAt.toISOString() });
});

// POST /requests/:id/safety-sos — SOS trigger during an active help session.
// Broadcasts an urgent alert to all admins and the other participant so they can
// respond. The actual 911 call is handled client-side; this endpoint ensures the
// platform is notified regardless of network conditions during the call.
//
// Status gate: only in-progress sessions (claimed / en_route / arrived) may trigger
// an SOS. Completed and cancelled sessions can never fire new alerts — this prevents
// historical participants from spamming admins with false alerts.
router.post("/requests/:id/safety-sos", requireAuth, async (req, res) => {
  const requestId = parseInt(String(req.params.id ?? ""), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  const callerId = req.authenticatedUserId!;
  const { role } = (req.body ?? {}) as { role?: string };

  const [request] = await db
    .select({
      requester_id: requestsTable.requester_id,
      helper_id: requestsTable.helper_id,
      title: requestsTable.title,
      status: requestsTable.status,
    })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });
  const isParticipant = request.requester_id === callerId || request.helper_id === callerId;
  if (!isParticipant) return res.status(403).json({ error: "Not a participant" });

  // Only permit SOS for genuinely active sessions. Completed/cancelled/open requests
  // are not in-person sessions — an SOS from them is either stale or abusive.
  const ACTIVE_STATUSES = ["claimed", "en_route", "arrived"];
  if (!ACTIVE_STATUSES.includes(request.status)) {
    return res.status(409).json({
      error: "SOS can only be triggered during an active help session (claimed, en-route, or arrived).",
      status: request.status,
    });
  }

  const callerName = await db.select({ name: usersTable.name }).from(usersTable)
    .where(eq(usersTable.id, callerId)).limit(1).then(r => r[0]?.name ?? "Unknown");

  // SAFETY: persist a durable "sos" report FIRST, before any broadcast/push attempt.
  // Broadcast only reaches admins who happen to be connected right now, and push can
  // fail silently — if either of those were the only record, an SOS could vanish
  // with no trace while the caller still got "ok: true". The reports table (visible
  // in the admin Reports/SOS queue) is the fallback of record. If this insert fails,
  // we tell the caller so — never a false "help is on the way".
  let reportId: number | undefined;
  try {
    const [inserted] = await db.insert(reportsTable).values({
      reporter_id: callerId,
      reported_request_id: requestId,
      type: "sos",
      description: `SOS triggered by ${callerName} (role: ${role ?? "unknown"}) on request "${request.title}".`,
      status: "pending",
    }).returning({ id: reportsTable.id });
    reportId = inserted?.id;
  } catch (err) {
    logger.error({ err, requestId, callerId }, "safety-sos: FAILED to persist SOS report — returning error, not false reassurance");
    return res.status(500).json({ error: "SOS could not be recorded. If this is an emergency, call 911 now." });
  }

  // Broadcast to all admin-connected clients — best-effort, already durably recorded above.
  try {
    broadcast({
      type: "safety_sos",
      payload: {
        request_id: requestId,
        report_id: reportId,
        request_title: request.title,
        triggered_by: callerId,
        triggered_by_name: callerName,
        role: role ?? "unknown",
        triggered_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    logger.error({ err, requestId, callerId, reportId }, "safety-sos: admin broadcast failed after durable persist");
  }

  // Notify the other participant — best-effort.
  const otherId = request.requester_id === callerId ? request.helper_id : request.requester_id;
  if (otherId) {
    try {
      sendToUser(otherId, {
        type: "safety_sos",
        payload: {
          request_id: requestId,
          message: `🚨 SOS activated by ${callerName} on request "${request.title}"`,
        },
      });
    } catch (err) {
      logger.error({ err, requestId, callerId, otherId }, "safety-sos: participant notify failed after durable persist");
    }
  }

  logger.warn({ requestId, callerId, role, reportId }, "SOS triggered during active help session");

  return res.json({ ok: true, report_id: reportId });
});

// POST /requests/:id/messages — send a chat message via REST (fallback if WS unavailable)
router.post("/requests/:id/messages", requireAuth, requireApproved, async (req, res) => {
  const requestId = parseInt(String(req.params.id ?? ""), 10);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  const callerId = req.authenticatedUserId!;
  const { content } = req.body as { content?: string };
  if (!content?.trim()) return res.status(400).json({ error: "Message content required" });
  const body = content.trim().slice(0, 2000);
  const moderation = moderatePostText(body);
  if (moderation.blocked) {
    await recordContentModerationEvent({
      contentType: "request_message",
      actorUserId: callerId,
      decision: "blocked",
      reason: moderation.reason,
    });
    return res.status(422).json({ error: "This message cannot be accepted.", moderation_status: "blocked" });
  }
  const storedModeration = moderationStorage(moderation);

  // Verify the caller is a participant
  const [request] = await db
    .select({ requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id })
    .from(requestsTable)
    .where(eq(requestsTable.id, requestId))
    .limit(1);

  if (!request) return res.status(404).json({ error: "Request not found" });

  const isParticipant = request.requester_id === callerId || request.helper_id === callerId;
  if (!isParticipant) return res.status(403).json({ error: "Not a participant of this request" });

  // A pair matched before either side blocked the other must not keep
  // messaging through the request thread.
  const counterpartId = requestChatCounterpartId(callerId, request.requester_id, request.helper_id);
  if (counterpartId !== null && await isBlockedBetween(callerId, counterpartId)) {
    return res.status(403).json({ error: "Messaging is blocked between these accounts." });
  }

  const [sender] = await db.select({ name: usersTable.name, avatar_url: usersTable.avatar_url }).from(usersTable).where(eq(usersTable.id, callerId)).limit(1);

  const [saved] = await db
    .insert(chatMessagesTable)
    .values({
      request_id: requestId,
      sender_id: callerId,
      content: body,
      moderation_status: storedModeration.moderation_status,
      moderation_reason: storedModeration.moderation_reason,
    })
    .returning();

  if (!saved) return res.status(500).json({ error: "Failed to save message" });
  await recordContentModerationEvent({
    contentType: "request_message",
    contentId: saved.id,
    actorUserId: callerId,
    decision: moderation.decision,
    reason: storedModeration.moderation_reason,
  });

  const messagePayload = {
    id: String(saved.id),
    request_id: requestId,
    sender_id: callerId,
    sender_name: sender?.name ?? "Unknown",
    sender_avatar: sender?.avatar_url ?? null,
    body,
    moderation_status: storedModeration.moderation_status,
    created_at: saved.sent_at?.toISOString() ?? new Date().toISOString(),
  };

  if (moderation.decision === "held") {
    sendToUser(callerId, {
      type: "chat_message",
      payload: { message: messagePayload, request_id: requestId },
    });
  } else {
    sendToRequestParticipants(request.requester_id, request.helper_id, {
      type: "chat_message",
      payload: { message: messagePayload, request_id: requestId },
    });
  }

  return res.status(201).json({ message: messagePayload });
});


export default router;
