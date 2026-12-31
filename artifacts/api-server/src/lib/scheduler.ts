/**
 * Scheduled Payment Reminder Worker
 *
 * Runs every 6 hours. Finds pending scheduled_payments whose scheduled_date
 * has passed and sends a push notification reminder to the requester.
 *
 * This fulfils the promise made in wallet.tsx: "we'll remind you".
 * Users still control fulfillment via the "Pay Now" button, but they get
 * a nudge when their target date arrives.
 */
import {
  db,
  scheduledPaymentsTable,
  walletCashoutsTable,
  usersTable,
  userSettingsTable,
  transactionsTable,
  communityStoriesTable,
  communityStoryMediaTable,
  communityStoryWatchDailyTable,
  communityStoryWatchEventKeysTable,
  exchangeListingsTable,
  exchangeSparksTable,
  exchangePickupRequestsTable,
  exchangeDigestDeliveriesTable,
  mediaAssetsTable,
  mediaProcessingJobsTable,
  requestsTable,
  stripeAccountsTable,
  disputesTable,
  payoutOperationsTable,
} from "@workspace/db";
import { logHandledFailure } from "./handled-failure";
import { randomUUID } from "node:crypto";
import { eq, and, inArray, isNull, isNotNull, asc, lt, lte, sql } from "drizzle-orm";
import { RELEASE_AUTO_AFTER_MS, RELEASE_SILENCE_MAX_AMOUNT } from "./payout-release-policy";
import { ACTIVE_DISPUTE_STATUSES } from "./dispute-cashout-hold";
import Stripe from "stripe";
import { sendPushToUser } from "../routes/push";
import { logger } from "./logger";
import { getStripeSecretKey } from "./stripe-config";
import { isAmbiguousStripeError } from "./stripe-errors";
import { buildCashoutTransferParams, cashoutIdempotencyKey } from "./stripe-cashout";
import { workerRan } from "./worker-registry";
import { deleteAssetStrict } from "./storage";
import { broadcast } from "./ws-hub";
import { createMessageNotification } from "./message-notifications";
import { isBlockedBetween } from "./user-blocks";
import { mediaStorageKeys } from "./media-cleanup";
import { buildExchangeSparkAuditEvent } from "./exchange-spark-audit";
import { deleteMomentAfterStrictMediaCleanup } from "./moment-media-cleanup";

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const STORY_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const COMMUNITY_STORY_WATCH_RETENTION_DAYS = 90;
const STORY_ORPHAN_MEDIA_RETENTION_MS = 24 * 60 * 60 * 1000;
const MEDIA_UPLOAD_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;
const MEDIA_CLEANUP_BATCH_SIZE = 100;
const SPARK_CLEANUP_CLAIM_MS = 10 * 60 * 1000;
const ACCOUNT_PURGE_INTERVAL_MS = 60 * 60 * 1000;
// Run hourly so a user's local weekly delivery window is not missed by a
// six-hour UTC cadence. The archival query remains idempotent and indexed.
const EXCHANGE_MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;
const EXCHANGE_STALE_DAYS = 30;
const EXCHANGE_DIGEST_RADIUS_MILES = 15;
const EXCHANGE_DIGEST_CLAIM_MS = 15 * 60 * 1000;
const EXCHANGE_DIGEST_MAX_ATTEMPTS = 8;
const EXCHANGE_DIGEST_RETRY_MS = 6 * 60 * 60 * 1000;

type ExchangeDigestListing = {
  id: number;
  title: string;
  listing_type: string;
  resource_type: string;
  category: string;
  neighborhood: string;
  latitude?: number | null;
  longitude?: number | null;
};

type ExchangeDigestPreferences = {
  needs: boolean;
  offers: boolean;
  goods: boolean;
  services: boolean;
  urgentAid: boolean;
};

type ArchivedExchangeListing = {
  id: number;
  seller_id: number;
  title: string;
};

type ExpiredExchangePickup = {
  id: number;
  listing_id: number;
  buyer_id: number;
};

function safeTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
    return timeZone;
  } catch {
    return "UTC";
  }
}

function localDateParts(now: Date, timeZone: string): { year: number; month: number; day: number; weekday: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: Number(value("year")),
    month: Number(value("month")),
    day: Number(value("day")),
    weekday: value("weekday"),
    hour: Number(value("hour")),
  };
}

function exchangeWeekKey(now = new Date(), timeZone = "UTC"): string {
  const local = localDateParts(now, timeZone);
  const date = new Date(Date.UTC(local.year, local.month - 1, local.day));
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - (day === 0 ? 6 : day - 1));
  return date.toISOString().slice(0, 10);
}

function exchangeDigestWindowOpen(now: Date, timeZone: string | null | undefined): boolean {
  const local = localDateParts(now, safeTimeZone(timeZone));
  // Monday morning in the user's timezone. The six-hour window is wide
  // enough for the hourly worker to tolerate restarts and DST transitions.
  return local.weekday === "Mon" && local.hour >= 8 && local.hour < 14;
}

async function archiveStaleExchangeListings(now = new Date()): Promise<ArchivedExchangeListing[]> {
  const cutoff = new Date(now.getTime() - EXCHANGE_STALE_DAYS * 24 * 60 * 60 * 1000);
  const archived = await db.update(exchangeListingsTable)
    .set({
      status: "archived",
       archived_at: now,
      archive_reason: "stale_after_30_days_without_active_coordination",
       updated_at: now,
    })
    .where(and(
      eq(exchangeListingsTable.status, "active"),
      lte(exchangeListingsTable.updated_at, cutoff),
      sql`NOT EXISTS (
        SELECT 1 FROM exchange_pickup_requests pickup
        WHERE pickup.listing_id = ${exchangeListingsTable.id}
          AND pickup.status IN ('requested', 'accepted')
      )`,
    ))
    .returning({
      id: exchangeListingsTable.id,
      seller_id: exchangeListingsTable.seller_id,
      title: exchangeListingsTable.title,
    });
  return archived;
}

export async function expireAbandonedExchangePickups(
  now = new Date(),
  pickupRequestId?: number,
): Promise<ExpiredExchangePickup[]> {
  return db.transaction(async (tx) => {
    const due = await tx.select({
      id: exchangePickupRequestsTable.id,
      listing_id: exchangePickupRequestsTable.listing_id,
      buyer_id: exchangePickupRequestsTable.buyer_id,
    }).from(exchangePickupRequestsTable)
      .where(and(
        eq(exchangePickupRequestsTable.status, "accepted"),
        lte(exchangePickupRequestsTable.coordination_expires_at, now),
        pickupRequestId === undefined ? undefined : eq(exchangePickupRequestsTable.id, pickupRequestId),
      ))
      .orderBy(exchangePickupRequestsTable.coordination_expires_at, exchangePickupRequestsTable.id)
      .limit(100)
      .for("update", { skipLocked: true });
    const expired: ExpiredExchangePickup[] = [];
    for (const pickup of due) {
      const [listing] = await tx.select({
        status: exchangeListingsTable.status,
        moderation_status: exchangeListingsTable.moderation_status,
      }).from(exchangeListingsTable)
        .where(eq(exchangeListingsTable.id, pickup.listing_id))
        .for("update")
        .limit(1);
      if (!listing || listing.status !== "reserved") {
        throw new Error(`EXCHANGE_EXPIRY_LISTING_STATE_CONFLICT:${pickup.listing_id}`);
      }
      const listingAvailableAgain = listing.moderation_status === "approved";
      const [updated] = await tx.update(exchangePickupRequestsTable)
        .set({ status: "expired", expired_at: now, updated_at: now })
        .where(and(eq(exchangePickupRequestsTable.id, pickup.id), eq(exchangePickupRequestsTable.status, "accepted")))
        .returning({ id: exchangePickupRequestsTable.id });
      if (!updated) throw new Error(`EXCHANGE_EXPIRY_PICKUP_STATE_CONFLICT:${pickup.id}`);
      const [updatedListing] = await tx.update(exchangeListingsTable)
        .set(listingAvailableAgain
          ? { status: "active", archived_at: null, archive_reason: null, updated_at: now }
          : {
            status: "archived",
            archived_at: now,
            archive_reason: "coordination_expired_while_listing_unapproved",
            updated_at: now,
          })
        .where(and(
          eq(exchangeListingsTable.id, pickup.listing_id),
          eq(exchangeListingsTable.status, "reserved"),
          eq(exchangeListingsTable.moderation_status, listing.moderation_status),
        ))
        .returning({ id: exchangeListingsTable.id });
      if (!updatedListing) throw new Error(`EXCHANGE_EXPIRY_LISTING_STATE_CONFLICT:${pickup.listing_id}`);
      expired.push(pickup);
    }
    return expired;
  });
}

async function notifyExpiredExchangePickups(): Promise<number> {
  // Recovery and notification are separate durable stages. A failed send
  // leaves this marker empty so another hourly run can retry both recipients.
  const pending = await db.select({
    id: exchangePickupRequestsTable.id,
    listing_id: exchangePickupRequestsTable.listing_id,
    buyer_id: exchangePickupRequestsTable.buyer_id,
    seller_id: exchangeListingsTable.seller_id,
    title: exchangeListingsTable.title,
    listing_status: exchangeListingsTable.status,
    moderation_status: exchangeListingsTable.moderation_status,
  }).from(exchangePickupRequestsTable)
    .innerJoin(exchangeListingsTable, eq(exchangeListingsTable.id, exchangePickupRequestsTable.listing_id))
    .where(and(
      eq(exchangePickupRequestsTable.status, "expired"),
      isNull(exchangePickupRequestsTable.expiry_notified_at),
    ))
    .orderBy(exchangePickupRequestsTable.id)
    .limit(100);
  const results = await Promise.allSettled(pending.map(async (pickup) => {
    const availableAgain = pickup.listing_status === "active" && pickup.moderation_status === "approved";
    const body = availableAgain
      ? `The 48-hour coordination window for “${pickup.title}” expired without both participants closing the loop. The approved listing is available again.`
      : `The 48-hour coordination window for “${pickup.title}” expired without both participants closing the loop. The listing remains archived and hidden; its owner can renew it after safety approval.`;
    const metadata = {
      exchange_listing_id: pickup.listing_id,
      exchange_pickup_request_id: pickup.id,
      action: "coordination_expired",
    };
    // A pair that blocked each other after acceptance must not receive
    // expiry notices naming the other side's listing/coordination: tag
    // each stored notification with the other participant as actor (the
    // central blocked-pair guard then suppresses it) and skip the direct
    // pushes. A failed lookup fails closed for this notice only; the
    // expiry marker below is still set so it does not retry hourly.
    let pairBlocked = false;
    if (pickup.buyer_id !== pickup.seller_id) {
      try {
        pairBlocked = await isBlockedBetween(pickup.buyer_id, pickup.seller_id);
      } catch (err) {
        logger.warn({ err, pickup_id: pickup.id }, "exchange-maintenance: expiry block check failed; notice skipped");
        pairBlocked = true;
      }
    }
    await Promise.all([
      createMessageNotification({
        userId: pickup.buyer_id,
        actorUserId: pickup.seller_id,
        type: "exchange",
        title: "Exchange coordination expired",
        body,
        actionUrl: "/community?tab=exchange",
        metadata,
      }),
      createMessageNotification({
        userId: pickup.seller_id,
        actorUserId: pickup.buyer_id,
        type: "exchange",
        title: "Exchange coordination expired",
        body,
        actionUrl: "/community?tab=exchange&mine=true",
        metadata,
      }),
    ]);
    await db.update(exchangePickupRequestsTable)
      .set({ expiry_notified_at: new Date() })
      .where(and(
        eq(exchangePickupRequestsTable.id, pickup.id),
        eq(exchangePickupRequestsTable.status, "expired"),
        isNull(exchangePickupRequestsTable.expiry_notified_at),
      ));
    if (!pairBlocked) {
      await Promise.allSettled([
        sendPushToUser(pickup.buyer_id, { title: "Exchange coordination expired", body, notifType: "task_accepted" }),
        sendPushToUser(pickup.seller_id, { title: "Exchange coordination expired", body, notifType: "task_accepted" }),
      ]);
    }
  }));
  for (const result of results) {
    if (result.status === "rejected") logger.warn({ err: result.reason }, "exchange-maintenance: expiry notification will retry");
  }
  return results.filter((result) => result.status === "fulfilled").length;
}

function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const radius = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos((lat1 * Math.PI) / 180)
      * Math.cos((lat2 * Math.PI) / 180)
      * Math.sin(dLng / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function findExchangeDigestListings(
  recipient: { id: number; lat: number | null; lng: number | null; area: string | null },
  preferences: ExchangeDigestPreferences,
): Promise<ExchangeDigestListing[]> {
  let listings: ExchangeDigestListing[] = [];
  const radiusMeters = EXCHANGE_DIGEST_RADIUS_MILES * 1609.344;
  const eligible = (listing: ExchangeDigestListing) => {
    if (listing.category === "urgent_aid") return preferences.urgentAid;
    const typeAllowed = listing.listing_type === "need" ? preferences.needs : preferences.offers;
    const resourceAllowed = listing.resource_type === "services" ? preferences.services : preferences.goods;
    return typeAllowed && resourceAllowed;
  };

  if (recipient.lat != null && recipient.lng != null) {
    try {
      const rows = await db.execute(sql`
        SELECT id, title, listing_type, resource_type, category, neighborhood
        FROM exchange_listings
        WHERE status = 'active'
          AND moderation_status = 'approved'
          AND NOT EXISTS (
            SELECT 1 FROM direct_message_blocks digest_block
            WHERE (digest_block.blocker_id = ${recipient.id} AND digest_block.blocked_id = exchange_listings.seller_id)
               OR (digest_block.blocker_id = exchange_listings.seller_id AND digest_block.blocked_id = ${recipient.id})
          )
          AND latitude IS NOT NULL
          AND longitude IS NOT NULL
          AND ST_DWithin(
            ST_MakePoint(${recipient.lng}, ${recipient.lat})::geography,
            ST_MakePoint(longitude, latitude)::geography,
            ${radiusMeters}
          )
        ORDER BY updated_at DESC, id DESC
         LIMIT 50
      `);
      listings = (rows.rows as ExchangeDigestListing[]).filter(eligible).slice(0, 5);
    } catch (err) {
      logger.warn({ err }, "exchange-digest: geospatial query unavailable; using indexed fallback");
    }

    // Development Postgres may not have PostGIS. Keep distance filtering
    // server-side with an indexed bounding box plus Haversine verification.
    if (listings.length === 0) {
      const latDelta = EXCHANGE_DIGEST_RADIUS_MILES / 69;
      const lngDelta = EXCHANGE_DIGEST_RADIUS_MILES
        / (69 * Math.max(0.25, Math.cos((recipient.lat * Math.PI) / 180)));
      const rows = await db.execute(sql`
        SELECT id, title, listing_type, resource_type, category, neighborhood, latitude, longitude
        FROM exchange_listings
        WHERE status = 'active'
          AND moderation_status = 'approved'
          AND NOT EXISTS (
            SELECT 1 FROM direct_message_blocks digest_block
            WHERE (digest_block.blocker_id = ${recipient.id} AND digest_block.blocked_id = exchange_listings.seller_id)
               OR (digest_block.blocker_id = exchange_listings.seller_id AND digest_block.blocked_id = ${recipient.id})
          )
          AND latitude BETWEEN ${recipient.lat - latDelta} AND ${recipient.lat + latDelta}
          AND longitude BETWEEN ${recipient.lng - lngDelta} AND ${recipient.lng + lngDelta}
        ORDER BY updated_at DESC, id DESC
        LIMIT 50
      `);
      listings = (rows.rows as ExchangeDigestListing[])
        .filter((listing) => listing.latitude != null && listing.longitude != null
          && haversineMiles(recipient.lat!, recipient.lng!, listing.latitude, listing.longitude) <= EXCHANGE_DIGEST_RADIUS_MILES)
        .filter(eligible)
        .slice(0, 5);
    }
  }

  // ZIP/neighborhood fallback keeps the digest useful when a member has not
  // shared coordinates with the API. The neighborhood index makes this an
  // indexed server-side lookup, and the coarse label is never exposed as GPS.
  if (listings.length === 0 && recipient.area?.trim()) {
    const rows = await db.execute(sql`
      SELECT id, title, listing_type, resource_type, category, neighborhood
      FROM exchange_listings
      WHERE status = 'active'
        AND moderation_status = 'approved'
          AND NOT EXISTS (
            SELECT 1 FROM direct_message_blocks digest_block
            WHERE (digest_block.blocker_id = ${recipient.id} AND digest_block.blocked_id = exchange_listings.seller_id)
               OR (digest_block.blocker_id = exchange_listings.seller_id AND digest_block.blocked_id = ${recipient.id})
          )
        AND neighborhood = ${recipient.area.trim()}
      ORDER BY updated_at DESC, id DESC
      LIMIT 50
    `);
    listings = (rows.rows as ExchangeDigestListing[]).filter(eligible).slice(0, 5);
  }

  return listings;
}

async function processExchangeDigest(now = new Date()): Promise<void> {
  const recipients = await db.select({
    id: usersTable.id,
    lat: usersTable.lat,
    lng: usersTable.lng,
    area: userSettingsTable.exchange_digest_area,
    timezone: userSettingsTable.exchange_digest_timezone,
    needs: userSettingsTable.notif_exchange_needs,
    offers: userSettingsTable.notif_exchange_offers,
    goods: userSettingsTable.notif_exchange_goods,
    services: userSettingsTable.notif_exchange_services,
    urgentAid: userSettingsTable.notif_exchange_urgent_aid,
  }).from(usersTable)
    .innerJoin(userSettingsTable, eq(userSettingsTable.user_id, usersTable.id))
    .where(and(
      eq(userSettingsTable.notif_exchange_digest, true),
      eq(userSettingsTable.notif_optional_paused, false),
      // Exchange browse is approved-only (requireApproved), so discovery
      // content must stop at the same standing line: a pending, denied,
      // suspended/banned, or pending-deletion account must not keep
      // receiving nearby listing titles and neighborhoods by push/email.
      eq(usersTable.approval_status, "approved"),
      eq(usersTable.is_suspended, false),
      eq(usersTable.deletion_status, "active"),
      sql`(${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1)`,
    ));

  for (const recipient of recipients) {
    const timeZone = safeTimeZone(recipient.timezone);
    const weekKey = exchangeWeekKey(now, timeZone);
    const [existingDelivery] = await db.select({
      id: exchangeDigestDeliveriesTable.id,
      delivered: exchangeDigestDeliveriesTable.delivered,
      terminal_failure: exchangeDigestDeliveriesTable.terminal_failure,
      claim_expires_at: exchangeDigestDeliveriesTable.claim_expires_at,
      next_attempt_at: exchangeDigestDeliveriesTable.next_attempt_at,
    }).from(exchangeDigestDeliveriesTable)
      .where(and(
        eq(exchangeDigestDeliveriesTable.user_id, recipient.id),
        eq(exchangeDigestDeliveriesTable.week_key, weekKey),
      ))
      .limit(1);
    if (existingDelivery?.delivered || existingDelivery?.terminal_failure) continue;
    if (!existingDelivery && !exchangeDigestWindowOpen(now, timeZone)) continue;
    if (existingDelivery?.next_attempt_at && existingDelivery.next_attempt_at > now) continue;
    if (existingDelivery?.claim_expires_at && existingDelivery.claim_expires_at > now) continue;

    const listings = await findExchangeDigestListings(recipient, {
      needs: recipient.needs ?? true,
      offers: recipient.offers ?? true,
      goods: recipient.goods ?? true,
      services: recipient.services ?? true,
      urgentAid: recipient.urgentAid ?? true,
    });
    if (listings.length === 0) continue;

    const claimToken = randomUUID();
    const claimExpiresAt = new Date(now.getTime() + EXCHANGE_DIGEST_CLAIM_MS);
    let deliveryId: number;
    if (existingDelivery) {
      const [claimed] = await db.update(exchangeDigestDeliveriesTable)
        .set({
          sent_at: now,
          listing_count: listings.length,
          claim_token: claimToken,
          claim_expires_at: claimExpiresAt,
          attempt_count: sql`${exchangeDigestDeliveriesTable.attempt_count} + 1`,
          last_error: null,
        })
        .where(and(
          eq(exchangeDigestDeliveriesTable.id, existingDelivery.id),
          eq(exchangeDigestDeliveriesTable.delivered, false),
          eq(exchangeDigestDeliveriesTable.terminal_failure, false),
          sql`(${exchangeDigestDeliveriesTable.claim_expires_at} IS NULL OR ${exchangeDigestDeliveriesTable.claim_expires_at} <= ${now})`,
          sql`(${exchangeDigestDeliveriesTable.next_attempt_at} IS NULL OR ${exchangeDigestDeliveriesTable.next_attempt_at} <= ${now})`,
        ))
        .returning({ id: exchangeDigestDeliveriesTable.id });
      if (!claimed) continue;
      deliveryId = claimed.id;
    } else {
      const [created] = await db.insert(exchangeDigestDeliveriesTable)
        .values({
          user_id: recipient.id,
          week_key: weekKey,
          listing_count: listings.length,
          sent_at: now,
          attempt_count: 1,
          claim_token: claimToken,
          claim_expires_at: claimExpiresAt,
        })
        .onConflictDoNothing({
          target: [exchangeDigestDeliveriesTable.user_id, exchangeDigestDeliveriesTable.week_key],
        })
        .returning({ id: exchangeDigestDeliveriesTable.id });
      if (!created) continue;
      deliveryId = created.id;
    }

    const body = listings
      .map((listing) => `${listing.listing_type === "need" ? "Need" : "Offer"}: ${listing.title} (${listing.neighborhood})`)
      .join(" · ");
    try {
      const delivery = await sendPushToUser(recipient.id, {
        title: "Your weekly Exchange neighborhood digest",
        body: `${listings.length} nearby post${listings.length === 1 ? "" : "s"}: ${body}`,
        notifType: "exchange_digest",
      });
      if (delivery.status === "delivered" || delivery.status === "email_fallback") {
        await db.update(exchangeDigestDeliveriesTable)
          .set({
            delivered: true,
            claim_token: null,
            claim_expires_at: null,
            next_attempt_at: null,
            last_error: null,
          })
          .where(and(
            eq(exchangeDigestDeliveriesTable.id, deliveryId),
            eq(exchangeDigestDeliveriesTable.claim_token, claimToken),
          ));
      } else if (delivery.status === "skipped") {
        await db.update(exchangeDigestDeliveriesTable)
          .set({
            claim_token: null,
            claim_expires_at: null,
            terminal_failure: true,
            last_error: "Notification preference changed before delivery",
          })
          .where(and(
            eq(exchangeDigestDeliveriesTable.id, deliveryId),
            eq(exchangeDigestDeliveriesTable.claim_token, claimToken),
          ));
      } else {
        const [attempt] = await db.select({ attempt_count: exchangeDigestDeliveriesTable.attempt_count })
          .from(exchangeDigestDeliveriesTable)
          .where(eq(exchangeDigestDeliveriesTable.id, deliveryId))
          .limit(1);
        // "no_subscriptions" is retryable while the weekly delivery window is
        // open, but it must still respect the same bounded-attempt terminal
        // state as provider failures. Otherwise one unsubscribed account is
        // retried forever on every maintenance tick.
        const terminalFailure = (attempt?.attempt_count ?? EXCHANGE_DIGEST_MAX_ATTEMPTS) >= EXCHANGE_DIGEST_MAX_ATTEMPTS;
        await db.update(exchangeDigestDeliveriesTable)
          .set({
            claim_token: null,
            claim_expires_at: null,
            next_attempt_at: terminalFailure ? null : new Date(now.getTime() + EXCHANGE_DIGEST_RETRY_MS),
            terminal_failure: terminalFailure,
            last_error: delivery.status,
          })
          .where(and(
            eq(exchangeDigestDeliveriesTable.id, deliveryId),
            eq(exchangeDigestDeliveriesTable.claim_token, claimToken),
          ));
      }
    } catch (err) {
      const [attempt] = await db.select({ attempt_count: exchangeDigestDeliveriesTable.attempt_count })
        .from(exchangeDigestDeliveriesTable)
        .where(eq(exchangeDigestDeliveriesTable.id, deliveryId))
        .limit(1);
      const terminalFailure = (attempt?.attempt_count ?? EXCHANGE_DIGEST_MAX_ATTEMPTS) >= EXCHANGE_DIGEST_MAX_ATTEMPTS;
      await db.update(exchangeDigestDeliveriesTable)
        .set({
          claim_token: null,
          claim_expires_at: null,
          next_attempt_at: terminalFailure ? null : new Date(now.getTime() + EXCHANGE_DIGEST_RETRY_MS),
          terminal_failure: terminalFailure,
          last_error: "push_exception",
        })
        .where(and(
          eq(exchangeDigestDeliveriesTable.id, deliveryId),
          eq(exchangeDigestDeliveriesTable.claim_token, claimToken),
        ))
        .catch((updateError) => logger.warn({ err: updateError, user_id: recipient.id }, "exchange-digest: failed to record retry state"));
      logger.warn({ err, user_id: recipient.id }, "exchange-digest: delivery failed; retry state recorded");
    }
  }
}

// ── Payout auto-release worker (P3 slice 3) ─────────────────────────────────
// Hourly scan for the adopted 24h auto-release backstop: completed
// immediate-pay requests the requester never confirmed, completed at
// least RELEASE_AUTO_AFTER_MS ago, at or below the silence threshold
// (above it, money NEVER releases on silence — it waits for requester
// confirmation or an admin check). The scan is only a pre-filter: every
// candidate is handed to releaseImmediatePayoutIfReleasable in
// routes/requests.ts, which re-evaluates the full policy (open dispute,
// unverified arrival, confirmation) before any Stripe transfer, and the
// transfer itself is idempotent via its payout_operations key, so
// re-scanning a row is safe. Candidates are restricted to helpers with
// a payouts-enabled Stripe account so unpayable rows cannot starve the
// bounded batch.
//
// Batch-starvation guard: the pre-filter ALSO excludes every row the
// release policy would hold for a non-time reason on an unconfirmed
// completion, plus rows already paid in full. Without this, the oldest
// 50 rows could be permanently held rows (an unverified arrival only
// the requester can clear, a dispute contesting the full amount) or
// already-settled rows, re-scanned every hour forever while releasable
// rows behind them never enter the batch. The helper still re-evaluates
// the full policy per candidate, so a race (dispute filed or payout
// completed between scan and release) is decided by the policy, not by
// this filter. Partially disputed rows stay candidates: their
// undisputed remainder is at or below the scan's silence threshold and
// may release.
const PAYOUT_AUTO_RELEASE_INTERVAL_MS = 60 * 60 * 1000;
const PAYOUT_AUTO_RELEASE_BATCH = 50;

export async function processPayoutAutoReleases(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - RELEASE_AUTO_AFTER_MS);
  const rows = await db
    .select({ request: requestsTable })
    .from(requestsTable)
    .innerJoin(stripeAccountsTable, eq(stripeAccountsTable.user_id, requestsTable.helper_id))
    .where(and(
      eq(requestsTable.status, "completed"),
      eq(requestsTable.payment_type, "immediate"),
      isNull(requestsTable.requester_confirmed_at),
      isNotNull(requestsTable.helper_id),
      isNotNull(requestsTable.completed_at),
      lte(requestsTable.completed_at, cutoff),
      sql`${requestsTable.pay_it_forward_amount} > 0`,
      lte(requestsTable.pay_it_forward_amount, RELEASE_SILENCE_MAX_AMOUNT),
      eq(stripeAccountsTable.payouts_enabled, true),
      isNotNull(stripeAccountsTable.stripe_account_id),
      // An unverified arrival verdict holds an unconfirmed completion
      // indefinitely (evaluatePayoutRelease: hold_arrival_unverified) —
      // only requester confirmation can clear it, and confirmed rows
      // are not this worker's candidates.
      sql`(${requestsTable.arrival_evidence_status} IS NULL OR ${requestsTable.arrival_evidence_status} NOT LIKE 'unverified%')`,
      // A fully-holding active dispute (unquantified, or quantified
      // amounts covering the whole payout) holds everything until the
      // dispute resolves; dispute-close re-evaluates the release then.
      sql`NOT EXISTS (
        SELECT 1 FROM ${disputesTable}
        WHERE ${disputesTable.request_id} = ${requestsTable.id}
          AND ${disputesTable.status} IN (${sql.join(ACTIVE_DISPUTE_STATUSES.map((s) => sql`${s}`), sql`, `)})
          AND ${disputesTable.disputed_amount} IS NULL
      )`,
      sql`COALESCE((
        SELECT SUM(${disputesTable.disputed_amount}) FROM ${disputesTable}
        WHERE ${disputesTable.request_id} = ${requestsTable.id}
          AND ${disputesTable.status} IN (${sql.join(ACTIVE_DISPUTE_STATUSES.map((s) => sql`${s}`), sql`, `)})
      ), 0) < ${requestsTable.pay_it_forward_amount}`,
      // Already paid in full (single transfer or completed tranches):
      // the release helper would transfer nothing, so the row must not
      // occupy a batch slot on every hourly scan.
      sql`COALESCE((
        SELECT SUM(${payoutOperationsTable.amount_cents}) FROM ${payoutOperationsTable}
        WHERE ${payoutOperationsTable.request_id} = ${requestsTable.id}
          AND ${payoutOperationsTable.helper_id} = ${requestsTable.helper_id}
          AND ${payoutOperationsTable.state} = 'completed'
      ), 0) < ROUND(${requestsTable.pay_it_forward_amount} * 100)`,
    ))
    .orderBy(asc(requestsTable.completed_at))
    .limit(PAYOUT_AUTO_RELEASE_BATCH);

  if (rows.length === 0) return 0;
  const { releaseImmediatePayoutIfReleasable } = await import("../routes/requests");
  let released = 0;
  for (const { request } of rows) {
    try {
      await releaseImmediatePayoutIfReleasable(request);
      released += 1;
    } catch (err) {
      logger.error({ err, request_id: request.id }, "payout-auto-release: release attempt failed — continuing");
    }
  }
  logger.info({ candidates: rows.length, attempted: released }, "payout-auto-release: backstop scan complete");
  return rows.length;
}

/** Start the payout auto-release worker. Runs every hour. */
export function startPayoutAutoReleaseWorker(): () => void {
  processPayoutAutoReleases().then(() => workerRan("payout-auto-release", true)).catch(() => { workerRan("payout-auto-release", false); });
  const interval = setInterval(() => {
    processPayoutAutoReleases().then(() => workerRan("payout-auto-release", true)).catch(() => { workerRan("payout-auto-release", false); });
  }, PAYOUT_AUTO_RELEASE_INTERVAL_MS);
  logger.info({ intervalMs: PAYOUT_AUTO_RELEASE_INTERVAL_MS }, "scheduler: payout auto-release worker started");
  return () => {
    clearInterval(interval);
    logger.info("scheduler: payout auto-release worker stopped");
  };
}

async function processExchangeMaintenance(): Promise<void> {
  try {
    const expiredPickups = await expireAbandonedExchangePickups();
    const notifiedCount = await notifyExpiredExchangePickups();
    if (expiredPickups.length > 0 || notifiedCount > 0) {
      logger.info({ count: expiredPickups.length, notified: notifiedCount }, "exchange-maintenance: abandoned accepted pickups expired");
    }
    const archivedListings = await archiveStaleExchangeListings();
    await processExchangeDigest();
    if (archivedListings.length > 0) {
      await Promise.allSettled(archivedListings.map((listing) => Promise.all([
        createMessageNotification({
          userId: listing.seller_id,
          type: "exchange",
          title: "Your Exchange post was archived",
          body: `“${listing.title}” was archived after 30 days without active coordination. Open Exchange to renew it when you are ready.`,
          actionUrl: "/community?tab=exchange&mine=true",
          metadata: { exchange_listing_id: listing.id, reason: "stale_after_30_days_without_active_coordination" },
        }),
        sendPushToUser(listing.seller_id, {
          title: "Your Exchange post was archived",
          body: `“${listing.title}” is no longer active. Open Exchange to renew it when you are ready.`,
          // Essential owner notice about their own post, not optional
          // Exchange discovery (which defaults off).
          notifType: "task_accepted",
        }),
      ])));
      logger.info({ count: archivedListings.length }, "exchange-maintenance: stale listings archived and owners notified");
    }
  } catch (err) {
    logger.error({ err }, "exchange-maintenance: run failed");
    throw err;
  }
}

export function startExchangeMaintenanceWorker(): () => void {
  processExchangeMaintenance()
    .then(() => workerRan("exchange-maintenance", true))
    .catch(() => workerRan("exchange-maintenance", false));
  const interval = setInterval(() => {
    processExchangeMaintenance()
      .then(() => workerRan("exchange-maintenance", true))
      .catch(() => workerRan("exchange-maintenance", false));
  }, EXCHANGE_MAINTENANCE_INTERVAL_MS);
  logger.info({ intervalMs: EXCHANGE_MAINTENANCE_INTERVAL_MS }, "scheduler: Exchange maintenance worker started");
  return () => clearInterval(interval);
}

async function processCommunityStoryCleanup(): Promise<void> {
  const expired = await db.select({
    id: communityStoriesTable.id,
    media_key: communityStoryMediaTable.storage_key,
    thumbnail_key: communityStoryMediaTable.thumbnail_storage_key,
  }).from(communityStoriesTable)
    .leftJoin(communityStoryMediaTable, eq(communityStoryMediaTable.story_id, communityStoriesTable.id))
    .where(and(
      lte(communityStoriesTable.expires_at, new Date()),
      eq(communityStoriesTable.archive_enabled, false),
      isNull(communityStoriesTable.featured_at),
    ));
  const ids = [...new Set(expired.map((row) => row.id))];
  const deletedIds: number[] = [];
  let cleanupFailed = false;

  // Expire upload sessions that were initialized but never completed. Locking
  // each row serializes expiry with the same-origin PUT: an upload already in
  // flight finishes before its object is tombstoned and cleaned, while a later
  // PUT observes the non-pending status and cannot recreate the object.
  const staleUploadCutoff = new Date(Date.now() - MEDIA_UPLOAD_SESSION_RETENTION_MS);
  const staleUploads = await db.transaction(async (tx) => {
    const due = await tx.select({
      id: mediaAssetsTable.id,
      original_key: mediaAssetsTable.original_key,
      thumbnail_key: mediaAssetsTable.thumbnail_key,
      variant_key: mediaAssetsTable.variant_key,
    }).from(mediaAssetsTable).where(and(
      eq(mediaAssetsTable.status, "pending"),
      lte(mediaAssetsTable.updated_at, staleUploadCutoff),
    ))
      .orderBy(mediaAssetsTable.updated_at, mediaAssetsTable.id)
      .limit(MEDIA_CLEANUP_BATCH_SIZE)
      .for("update", { skipLocked: true });
    const expiredUploads = [];
    for (const asset of due) {
      const [tombstone] = await tx.update(mediaAssetsTable).set({
        status: "deleted",
        metadata: sql`jsonb_set(jsonb_set(${mediaAssetsTable.metadata}, '{storage_cleanup_pending}', 'true'::jsonb, true), '{stale_upload_cleanup_pending}', 'true'::jsonb, true)`,
        updated_at: new Date(),
      }).where(and(
        eq(mediaAssetsTable.id, asset.id),
        eq(mediaAssetsTable.status, "pending"),
      )).returning({ id: mediaAssetsTable.id });
      if (tombstone) expiredUploads.push(asset);
    }
    return expiredUploads;
  });
  if (staleUploads.length > 0) {
    logger.info({ count: staleUploads.length }, "media cleanup: stale pending upload sessions expired");
  }

  const staleExchangeListingDrafts = await db.transaction(async (tx) => {
    const due = await tx.select({
      id: mediaAssetsTable.id,
      original_key: mediaAssetsTable.original_key,
      thumbnail_key: mediaAssetsTable.thumbnail_key,
      variant_key: mediaAssetsTable.variant_key,
    }).from(mediaAssetsTable).where(and(
      eq(mediaAssetsTable.context_kind, "exchange_listing_draft"),
      inArray(mediaAssetsTable.status, ["processing", "ready", "failed"]),
      lte(mediaAssetsTable.updated_at, staleUploadCutoff),
    ))
      .orderBy(mediaAssetsTable.updated_at, mediaAssetsTable.id)
      .limit(MEDIA_CLEANUP_BATCH_SIZE)
      .for("update", { skipLocked: true });
    const expired: typeof due = [];
    for (const asset of due) {
      const [tombstone] = await tx.update(mediaAssetsTable).set({
        status: "deleted",
        metadata: sql`jsonb_set(jsonb_set(${mediaAssetsTable.metadata}, '{storage_cleanup_pending}', 'true'::jsonb, true), '{stale_exchange_listing_draft_cleanup_pending}', 'true'::jsonb, true)`,
        updated_at: new Date(),
      }).where(and(
        eq(mediaAssetsTable.id, asset.id),
        eq(mediaAssetsTable.context_kind, "exchange_listing_draft"),
        inArray(mediaAssetsTable.status, ["processing", "ready", "failed"]),
      )).returning({ id: mediaAssetsTable.id });
      if (tombstone) expired.push(asset);
    }
    return expired;
  });
  if (staleExchangeListingDrafts.length > 0) {
    logger.info({ count: staleExchangeListingDrafts.length }, "media cleanup: stale Exchange listing drafts expired");
  }

  const tombstoneCleanup = await db.transaction(async (tx) => {
    const tombstones = await tx.select({
      id: mediaAssetsTable.id,
      original_key: mediaAssetsTable.original_key,
      thumbnail_key: mediaAssetsTable.thumbnail_key,
      variant_key: mediaAssetsTable.variant_key,
      cleanup_keys: mediaAssetsTable.cleanup_keys,
      metadata: mediaAssetsTable.metadata,
    }).from(mediaAssetsTable).where(and(
      eq(mediaAssetsTable.status, "deleted"),
      sql`${mediaAssetsTable.metadata}->>'storage_cleanup_pending' = 'true'`,
    ))
      // Oldest retry timestamp first guarantees assets that have never been
      // reached move ahead of repeatedly failing early rows. Locks make the
      // bounded batch a claim across concurrent API scheduler instances.
      .orderBy(mediaAssetsTable.updated_at, mediaAssetsTable.id)
      .limit(MEDIA_CLEANUP_BATCH_SIZE)
      .for("update", { skipLocked: true });
    const activeProcessing = tombstones.length === 0
      ? []
      : await tx.select({ media_asset_id: mediaProcessingJobsTable.media_asset_id })
        .from(mediaProcessingJobsTable)
        .where(and(
          inArray(mediaProcessingJobsTable.media_asset_id, tombstones.map((asset) => asset.id)),
          eq(mediaProcessingJobsTable.status, "processing"),
        ));
    const activeProcessingAssetIds = new Set(activeProcessing.map((job) => job.media_asset_id));
    const failedAssetIds: number[] = [];
    for (const asset of tombstones) {
      if (activeProcessingAssetIds.has(asset.id)) {
        await tx.update(mediaAssetsTable).set({ updated_at: new Date() })
          .where(and(
            eq(mediaAssetsTable.id, asset.id),
            eq(mediaAssetsTable.status, "deleted"),
            sql`${mediaAssetsTable.metadata}->>'storage_cleanup_pending' = 'true'`,
          ));
        continue;
      }
      try {
        const keys = mediaStorageKeys(asset);
        for (const key of keys) await deleteAssetStrict(key);
        if (asset.metadata?.["account_cleanup_pending"] === true
          || asset.metadata?.["stale_upload_cleanup_pending"] === true
          || asset.metadata?.["stale_exchange_listing_draft_cleanup_pending"] === true) {
          // Account erasure and expired upload sessions remove their database
          // key ledger only after every strict object deletion succeeds.
          await tx.delete(mediaAssetsTable).where(and(
            eq(mediaAssetsTable.id, asset.id),
            eq(mediaAssetsTable.status, "deleted"),
          ));
        } else {
          await tx.update(mediaAssetsTable)
            .set({
              metadata: sql`jsonb_set(${mediaAssetsTable.metadata}, '{storage_cleanup_pending}', 'false'::jsonb, true)`,
              updated_at: new Date(),
            })
            .where(and(eq(mediaAssetsTable.id, asset.id), eq(mediaAssetsTable.status, "deleted")));
        }
      } catch (err) {
        failedAssetIds.push(asset.id);
        // Bump the retry timestamp while the row is still claimed. Ordering on
        // updated_at puts this failure behind unattempted tombstones next run.
        await tx.update(mediaAssetsTable)
          .set({ updated_at: new Date() })
          .where(and(
            eq(mediaAssetsTable.id, asset.id),
            eq(mediaAssetsTable.status, "deleted"),
            sql`${mediaAssetsTable.metadata}->>'storage_cleanup_pending' = 'true'`,
          ));
        logger.error({ err, mediaAssetId: asset.id }, "media cleanup: deleted object cleanup will retry");
      }
    }
    return { count: tombstones.length, failedAssetIds };
  });
  if (tombstoneCleanup.failedAssetIds.length > 0) cleanupFailed = true;
  if (tombstoneCleanup.count > 0) {
    logger.info({
      processed: tombstoneCleanup.count,
      failed: tombstoneCleanup.failedAssetIds.length,
    }, "media cleanup: durable tombstones processed");
  }
  for (const id of ids) {
    // Claim expiry atomically with the opt-in retention check. If an archive
    // or feature write wins first, cleanup leaves the Moment and its objects
    // untouched; once claimed, owner mutations can no longer race deletion.
    const [claimed] = await db.update(communityStoriesTable)
      .set({ status: "deletion_pending" })
      .where(and(
        eq(communityStoriesTable.id, id),
        lte(communityStoriesTable.expires_at, new Date()),
        eq(communityStoriesTable.archive_enabled, false),
        isNull(communityStoriesTable.featured_at),
      ))
      .returning({ id: communityStoriesTable.id });
    if (!claimed) continue;
    const universalAssets = await db.select({
      id: mediaAssetsTable.id,
      original_key: mediaAssetsTable.original_key,
      thumbnail_key: mediaAssetsTable.thumbnail_key,
      variant_key: mediaAssetsTable.variant_key,
      cleanup_keys: mediaAssetsTable.cleanup_keys,
      metadata: mediaAssetsTable.metadata,
    }).from(mediaAssetsTable).where(and(
      eq(mediaAssetsTable.context_kind, "story"),
      eq(mediaAssetsTable.context_id, id),
    ));
    const assetIds = universalAssets.map((asset) => asset.id);
    if (assetIds.length) {
      await db.update(mediaProcessingJobsTable).set({
        status: "cancelled",
        updated_at: new Date(),
      }).where(and(
        inArray(mediaProcessingJobsTable.media_asset_id, assetIds),
        inArray(mediaProcessingJobsTable.status, ["queued", "failed"]),
      ));
      const [processingJob] = await db.select({ id: mediaProcessingJobsTable.id })
        .from(mediaProcessingJobsTable)
        .where(and(
          inArray(mediaProcessingJobsTable.media_asset_id, assetIds),
          eq(mediaProcessingJobsTable.status, "processing"),
        ))
        .limit(1);
      if (processingJob) {
        cleanupFailed = true;
        continue;
      }
      await db.update(mediaAssetsTable).set({
        status: "deletion_pending",
        updated_at: new Date(),
      }).where(inArray(mediaAssetsTable.id, assetIds));
    }
    const legacyKeys = expired.filter((row) => row.id === id)
      .flatMap((row) => [row.media_key, row.thumbnail_key]);
    const keys = [...new Set([
      ...legacyKeys.filter((key): key is string => Boolean(key)),
      ...universalAssets.flatMap((asset) => mediaStorageKeys(asset)),
    ])];
    try {
      // Storage deletion is idempotent; only remove the database owner after
      // every object deletion succeeds so the next hourly pass can retry.
      await deleteMomentAfterStrictMediaCleanup(
        keys,
        deleteAssetStrict,
        async () => {
          // Retain universal rows as cleanup tombstones until the orphan pass
          // has repeated deletion after the maximum expected in-flight window.
          await db.delete(communityStoriesTable).where(eq(communityStoriesTable.id, id));
        },
      );
      deletedIds.push(id);
    } catch {
      cleanupFailed = true;
      logger.error({ storyId: id }, "community-story cleanup: storage/database cleanup will retry");
    }
  }
  const orphanedAssets = await db.select({
    id: mediaAssetsTable.id,
    original_key: mediaAssetsTable.original_key,
    thumbnail_key: mediaAssetsTable.thumbnail_key,
    variant_key: mediaAssetsTable.variant_key,
    cleanup_keys: mediaAssetsTable.cleanup_keys,
    metadata: mediaAssetsTable.metadata,
  }).from(mediaAssetsTable).where(and(
    eq(mediaAssetsTable.context_kind, "story"),
    sql`NOT EXISTS (SELECT 1 FROM community_stories WHERE community_stories.id = ${mediaAssetsTable.context_id})`,
    lte(mediaAssetsTable.updated_at, new Date(Date.now() - STORY_ORPHAN_MEDIA_RETENTION_MS)),
  ));
  for (const asset of orphanedAssets) {
    try {
      const keys = mediaStorageKeys(asset);
      for (const key of keys) await deleteAssetStrict(key);
      await db.delete(mediaAssetsTable).where(eq(mediaAssetsTable.id, asset.id));
    } catch {
      cleanupFailed = true;
      logger.error({ mediaAssetId: asset.id }, "community-story cleanup: orphan media cleanup will retry");
    }
  }
  // Recover a Spark claimed by a scheduler instance that exited mid-cleanup.
  // The claim state prevents duplicate storage deletion while still making a
  // process crash retryable.
  await db.update(exchangeSparksTable).set({
    status: "deletion_pending",
    updated_at: new Date(),
  }).where(and(
    eq(exchangeSparksTable.status, "deleting"),
    lte(exchangeSparksTable.updated_at, new Date(Date.now() - SPARK_CLEANUP_CLAIM_MS)),
  ));
  await db.update(exchangeSparksTable).set({
    status: "deletion_pending",
    updated_at: new Date(),
  }).where(and(
    eq(exchangeSparksTable.status, "draft"),
    lte(exchangeSparksTable.draft_expires_at, new Date()),
  ));
  const deletingSparks = await db.transaction(async (tx) => {
    const due = await tx.select({
      id: exchangeSparksTable.id,
      author_user_id: exchangeSparksTable.author_user_id,
    }).from(exchangeSparksTable)
      .where(eq(exchangeSparksTable.status, "deletion_pending"))
      .limit(MEDIA_CLEANUP_BATCH_SIZE)
      .for("update", { skipLocked: true });
    if (!due.length) return due;
    await tx.update(exchangeSparksTable).set({
      status: "deleting",
      updated_at: new Date(),
    }).where(and(
      inArray(exchangeSparksTable.id, due.map((spark) => spark.id)),
      eq(exchangeSparksTable.status, "deletion_pending"),
    ));
    return due;
  });
  for (const spark of deletingSparks) {
    const assets = await db.select({
      id: mediaAssetsTable.id,
      original_key: mediaAssetsTable.original_key,
      thumbnail_key: mediaAssetsTable.thumbnail_key,
      variant_key: mediaAssetsTable.variant_key,
      cleanup_keys: mediaAssetsTable.cleanup_keys,
      metadata: mediaAssetsTable.metadata,
    }).from(mediaAssetsTable).where(and(
      eq(mediaAssetsTable.context_kind, "exchange_spark"),
      eq(mediaAssetsTable.context_id, spark.id),
    ));
    const assetIds = assets.map((asset) => asset.id);
    if (assetIds.length) {
      await db.update(mediaProcessingJobsTable).set({
        status: "cancelled",
        updated_at: new Date(),
      }).where(and(
        inArray(mediaProcessingJobsTable.media_asset_id, assetIds),
        inArray(mediaProcessingJobsTable.status, ["queued", "failed"]),
      ));
      const [processingJob] = await db.select({ id: mediaProcessingJobsTable.id })
        .from(mediaProcessingJobsTable)
        .where(and(
          inArray(mediaProcessingJobsTable.media_asset_id, assetIds),
          eq(mediaProcessingJobsTable.status, "processing"),
        ))
        .limit(1);
      if (processingJob) {
        cleanupFailed = true;
        logger.info(buildExchangeSparkAuditEvent({
          action: "cleanup_result",
          actorUserId: spark.author_user_id,
          sparkId: spark.id,
          deleted: false,
          reason: "media_processing",
        }));
        await db.update(exchangeSparksTable).set({
          status: "deletion_pending",
          updated_at: new Date(),
        }).where(and(
          eq(exchangeSparksTable.id, spark.id),
          eq(exchangeSparksTable.status, "deleting"),
        ));
        continue;
      }
      await db.update(mediaAssetsTable).set({
        status: "deletion_pending",
        updated_at: new Date(),
      }).where(inArray(mediaAssetsTable.id, assetIds));
    }
    const keys = [...new Set(assets.flatMap((asset) => mediaStorageKeys(asset)))];
    try {
      for (const key of keys) await deleteAssetStrict(key);
    } catch {
      cleanupFailed = true;
      logger.info(buildExchangeSparkAuditEvent({
        action: "cleanup_result",
        actorUserId: spark.author_user_id,
        sparkId: spark.id,
        deleted: false,
        reason: "storage_cleanup_failed",
      }));
      await db.update(exchangeSparksTable).set({
        status: "deletion_pending",
        updated_at: new Date(),
      }).where(and(
        eq(exchangeSparksTable.id, spark.id),
        eq(exchangeSparksTable.status, "deleting"),
      ));
      logger.error({ sparkId: spark.id }, "Exchange Spark cleanup: storage cleanup will retry");
      continue;
    }

    try {
      // Keep media rows as tombstones. The orphan pass repeats deletion after
      // the upload-session retention window to catch late in-flight PUTs.
      const deletedSpark = await db.delete(exchangeSparksTable)
        .where(eq(exchangeSparksTable.id, spark.id))
        .returning({ id: exchangeSparksTable.id });
      if (deletedSpark.length > 0) {
        logger.info(buildExchangeSparkAuditEvent({
          action: "cleanup_result",
          actorUserId: spark.author_user_id,
          sparkId: spark.id,
          deleted: true,
        }));
      } else {
        cleanupFailed = true;
        logger.info(buildExchangeSparkAuditEvent({
          action: "cleanup_result",
          actorUserId: spark.author_user_id,
          sparkId: spark.id,
          deleted: false,
          reason: "row_missing_after_cleanup",
        }));
      }
    } catch {
      cleanupFailed = true;
      logger.info(buildExchangeSparkAuditEvent({
        action: "cleanup_result",
        actorUserId: spark.author_user_id,
        sparkId: spark.id,
        deleted: false,
        reason: "row_cleanup_failed",
      }));
      await db.update(exchangeSparksTable).set({
        status: "deletion_pending",
        updated_at: new Date(),
      }).where(and(
        eq(exchangeSparksTable.id, spark.id),
        eq(exchangeSparksTable.status, "deleting"),
      ));
      logger.error({ sparkId: spark.id }, "Exchange Spark cleanup: database row cleanup will retry");
    }
  }
  const orphanedSparkAssets = await db.select({
    id: mediaAssetsTable.id,
    original_key: mediaAssetsTable.original_key,
    thumbnail_key: mediaAssetsTable.thumbnail_key,
    variant_key: mediaAssetsTable.variant_key,
    cleanup_keys: mediaAssetsTable.cleanup_keys,
    metadata: mediaAssetsTable.metadata,
  }).from(mediaAssetsTable).where(and(
    eq(mediaAssetsTable.context_kind, "exchange_spark"),
    sql`NOT EXISTS (SELECT 1 FROM exchange_sparks WHERE exchange_sparks.id = ${mediaAssetsTable.context_id})`,
    lte(mediaAssetsTable.updated_at, new Date(Date.now() - STORY_ORPHAN_MEDIA_RETENTION_MS)),
  ));
  for (const asset of orphanedSparkAssets) {
    try {
      const keys = mediaStorageKeys(asset);
      for (const key of keys) await deleteAssetStrict(key);
      await db.delete(mediaAssetsTable).where(eq(mediaAssetsTable.id, asset.id));
    } catch {
      cleanupFailed = true;
      logger.error({ mediaAssetId: asset.id }, "Exchange Spark cleanup: orphan media cleanup will retry");
    }
  }
  if (deletedIds.length) {
    broadcast({ type: "community_story_expired", payload: { story_ids: deletedIds } });
    logger.info({ count: deletedIds.length }, "community-story cleanup: expired stories and assets removed");
  }
  const retentionStart = new Date();
  retentionStart.setUTCHours(0, 0, 0, 0);
  retentionStart.setUTCDate(retentionStart.getUTCDate() - (COMMUNITY_STORY_WATCH_RETENTION_DAYS - 1));
  const retentionStartDay = retentionStart.toISOString().slice(0, 10);
  await Promise.all([
    db.delete(communityStoryWatchDailyTable).where(lt(communityStoryWatchDailyTable.play_day, retentionStartDay)),
    db.delete(communityStoryWatchEventKeysTable).where(lt(communityStoryWatchEventKeysTable.play_day, retentionStartDay)),
  ]);
  if (cleanupFailed) throw new Error("COMMUNITY_STORY_STORAGE_CLEANUP_FAILED");
}

export function startCommunityStoryCleanupWorker(): () => void {
  processCommunityStoryCleanup().then(() => workerRan("community-story-cleanup", true)).catch((err) => { logger.warn({ err }, "community-story cleanup: initial run failed"); workerRan("community-story-cleanup", false); });
  const interval = setInterval(() => {
    processCommunityStoryCleanup().then(() => workerRan("community-story-cleanup", true)).catch((err) => { logger.warn({ err }, "community-story cleanup: run failed"); workerRan("community-story-cleanup", false); });
  }, STORY_CLEANUP_INTERVAL_MS);
  logger.info({ intervalMs: STORY_CLEANUP_INTERVAL_MS }, "scheduler: Community Story cleanup worker started");
  return () => clearInterval(interval);
}

/**
 * Completes the delayed account-deletion lifecycle.
 *
 * The deletion route anonymizes the account immediately so it cannot log in
 * or appear as an active person. This pass records the end of the 30-day
 * retention window. It is intentionally an atomic status transition: if
 * multiple API instances run the pass, only one can claim each row.
 */
export async function processScheduledAccountPurges(now = new Date()): Promise<number> {
  const purged = await db
    .update(usersTable)
    .set({ deletion_status: "purged", updated_at: now })
    .where(and(
      eq(usersTable.deletion_status, "pending_purge"),
      lte(usersTable.deletion_scheduled_at, now),
      sql`NOT EXISTS (
        SELECT 1
        FROM media_assets
        WHERE media_assets.owner_user_id = ${usersTable.id}
          AND (
            media_assets.metadata->>'storage_cleanup_pending' = 'true'
            OR media_assets.metadata->>'account_cleanup_pending' = 'true'
          )
      )`,
    ))
    .returning({ id: usersTable.id });

  if (purged.length > 0) {
    logger.info({ count: purged.length }, "account-purge: completed scheduled deletions");
  }
  return purged.length;
}

/** Start the scheduled account purge pass. Runs hourly on every API instance. */
export function startScheduledAccountPurgeWorker(): () => void {
  processScheduledAccountPurges()
    .then(() => workerRan("account-purge", true))
    .catch((err) => {
      logger.error({ err }, "account-purge: initial run failed");
      workerRan("account-purge", false);
    });
  const interval = setInterval(() => {
    processScheduledAccountPurges()
      .then(() => workerRan("account-purge", true))
      .catch((err) => {
        logger.error({ err }, "account-purge: scheduled run failed");
        workerRan("account-purge", false);
      });
  }, ACCOUNT_PURGE_INTERVAL_MS);

  logger.info({ intervalMs: ACCOUNT_PURGE_INTERVAL_MS }, "account-purge: worker started");
  return () => {
    clearInterval(interval);
    logger.info("account-purge: worker stopped");
  };
}

async function processScheduledReminders(): Promise<void> {
  const now = new Date();

  let due: (typeof scheduledPaymentsTable.$inferSelect)[] = [];
  try {
    due = await db
      .select()
      .from(scheduledPaymentsTable)
      .where(
        and(
          eq(scheduledPaymentsTable.status, "pending"),
          lte(scheduledPaymentsTable.scheduled_date, now),
          // Dedup: only send if never reminded OR last reminder was > 24 hours ago.
          // Without this, a user who intends to pay later receives a new push every
          // 6 hours indefinitely for the same payment — feels spammy and erodes trust.
          // The column is added by migration 0042; IS NULL covers rows from before the migration.
          sql`(${scheduledPaymentsTable.last_reminder_sent_at} IS NULL
            OR ${scheduledPaymentsTable.last_reminder_sent_at} < NOW() - INTERVAL '24 hours')`
        )
      );
  } catch (err) {
    logger.error({ err }, "scheduler: failed to query scheduled_payments");
    return;
  }

  if (due.length === 0) return;

  logger.info({ count: due.length }, "scheduler: sending scheduled payment reminders");

  for (const payment of due) {
    const d = payment.scheduled_date.toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
    });

    const sent = await sendPushToUser(payment.user_id, {
      title: "💙 Niakofa Reminder",
      body: `Reminder: your $${payment.amount.toFixed(2)} contribution is due ${d}. Pay manually from Wallet; no card is charged automatically. The existing pledge lifecycle still applies.`,
      urgency: "normal",
      requestId: payment.request_id ?? undefined,
      notifType: "pledge_reminders" as const,
    }).then(() => true).catch(() => false);

    // Record the send time so this payment isn't reminded again within 24 hours.
    // Failure here is non-critical — worst case is one extra nudge on the next run.
    if (sent) {
      await db
        .update(scheduledPaymentsTable)
        .set({ last_reminder_sent_at: new Date() })
        .where(eq(scheduledPaymentsTable.id, payment.id))
        .catch(err => logger.warn({ err, payment_id: payment.id }, "scheduled-payment reminder: last_reminder_sent_at update failed — continuing"));
    }
  }
}

// ─── Pay-It-Forward Nudge Worker ─────────────────────────────────────────────
// Sends time-based repayment nudges to requesters who completed a PIF task
// but haven't made any repayment yet and set no scheduled payment.
// Windows: 2 days, 14 days, 60 days after task completion.
//
// Dedup: in-memory Set (`${requestId}:${windowDays}`). Resets on server
// restart — worst case is one extra push per window after a restart, which
// is acceptable. This mirrors the anomaly-worker dedup pattern.

const _pifNudgeSent = new Set<string>();

const PIF_NUDGE_WINDOWS = [2, 14, 60] as const;

function _pifNudgeCopy(days: number): { title: string; body: string } {
  if (days === 2) return {
    title: "Pay It Forward — 2-Day Check-In",
    body: "You chose this pledge. Wallet repayments are manual; the existing two-year lifecycle and trust-score rules apply.",
  };
  if (days === 14) return {
    title: "Pay It Forward — 2-Week Check-In",
    body: "Your optional pledge remains active. Repayments are manual; unpaid balances follow the two-year lifecycle and may affect your trust score.",
  };
  return {
    title: "Pay It Forward — 2-Month Check-In",
    body: "Your Pay It Forward pledge remains active. Wallet payments are manual; the existing two-year lifecycle and trust-score rules apply.",
  };
}

async function processPifNudges(): Promise<void> {
  const now = new Date();
  const { db, requestsTable } = await import("@workspace/db");
  const { eq, and, sql } = await import("drizzle-orm");

  let unpaid: { id: number; requester_id: number; completed_at: Date | null }[] = [];
  try {
    unpaid = await db
      .select({
        id: requestsTable.id,
        requester_id: requestsTable.requester_id,
        completed_at: requestsTable.completed_at,
      })
      .from(requestsTable)
      .where(
        and(
          eq(requestsTable.payment_type, "pay_it_forward"),
          eq(requestsTable.status, "completed"),
          // Nothing repaid yet
          sql`COALESCE(${requestsTable.pledge_paid}, 0) = 0`,
          // Completed but within 2 years — no point nudging ancient rows
          sql`${requestsTable.completed_at} > NOW() - INTERVAL '730 days'`,
          sql`${requestsTable.completed_at} IS NOT NULL`,
        )
      );
  } catch (err) {
    logger.error({ err }, "pif-nudge: query failed");
    return;
  }

  for (const req of unpaid) {
    if (!req.completed_at) continue;
    const daysSince = (now.getTime() - req.completed_at.getTime()) / (1000 * 60 * 60 * 24);

    for (const windowDays of PIF_NUDGE_WINDOWS) {
      // ±6 h window around the target day so we don't miss the trigger
      if (daysSince < windowDays - 0.25 || daysSince >= windowDays + 0.5) continue;

      const key = `${req.id}:${windowDays}`;
      if (_pifNudgeSent.has(key)) continue;
      _pifNudgeSent.add(key);

      const copy = _pifNudgeCopy(windowDays);
      try {
        await sendPushToUser(req.requester_id, {
          title: copy.title,
          body: copy.body,
          urgency: "normal",
          requestId: req.id,
          notifType: "pledge_reminders" as const,
        });
        logger.info({ request_id: req.id, window_days: windowDays }, "pif-nudge: reminder sent");
      } catch (error) {
        logHandledFailure("scheduler.daily-kindness-reminder", error);
      }
    }
  }
}

// ─── Pledge Default Worker ────────────────────────────────────────────────────
// After 2 years with no repayment, a PIF pledge is considered defaulted.
// This worker:
//   1. Finds completed PIF requests with pledge_paid=0 after the 2-year grace window
//   2. Sets pledge_status='defaulted'
//   3. Applies a trust-score penalty (-10 points, floored at 0)
//   4. Logs the action for the admin audit trail
//
// A pledge is optional when creating a request. Once entered, the two-year
// grace window, overdue status, trust-score penalty, and separate posting limit
// remain in force. An overdue status alone does not block new requests.
// Admin can restore pledge_status manually at any time.

const PLEDGE_DEFAULT_DAYS = 730;

export async function processPledgeDefaults(): Promise<void> {
  const { db, requestsTable, usersTable } = await import("@workspace/db");
  const { eq, and, sql } = await import("drizzle-orm");

  // Single eligibility definition shared by the scan and the atomic update
  // below, so the two can never drift: a pledge that stops being eligible
  // between the scan and its update (repaid in full, hardship filed, admin
  // resolution) must not be defaulted or penalized.
  const eligibility = [
    eq(requestsTable.payment_type, "pay_it_forward"),
    eq(requestsTable.status, "completed"),
    eq(requestsTable.pledge_status, "active"), // only active pledges; forgiven/written_off already resolved
    // Any unpaid balance (partial or zero) — mirrors pledge-worker.ts eligibility
    sql`COALESCE(${requestsTable.pledge_paid}, 0) < COALESCE(${requestsTable.pledge_amount}, 0)`,
    // Hardship exemption — admin reviews these separately, never auto-default them
    sql`${requestsTable.hardship_requested_at} IS NULL`,
    // Past the grace window since completion.
    // MAKE_INTERVAL is fully parameterized — avoids sql.raw for interval construction.
    sql`${requestsTable.completed_at} < NOW() - MAKE_INTERVAL(days => ${PLEDGE_DEFAULT_DAYS})`,
    sql`${requestsTable.completed_at} IS NOT NULL`,
  ];

  let overdue: { id: number; requester_id: number; completed_at: Date | null }[] = [];
  try {
    overdue = await db
      .select({
        id: requestsTable.id,
        requester_id: requestsTable.requester_id,
        completed_at: requestsTable.completed_at,
      })
      .from(requestsTable)
      .where(and(...eligibility));
  } catch (err) {
    logger.error({ err }, "pledge-default: query failed");
    return;
  }

  if (overdue.length === 0) return;

  logger.info({ count: overdue.length }, "pledge-default: processing overdue pledges");

  for (const req of overdue) {
    try {
      // Atomic conditional update re-checking full eligibility (not just
      // pledge_status='active'): prevents double-processing across instances
      // AND defaulting a pledge that was repaid in full, put into hardship
      // review, or otherwise resolved after the scan above.
      const updated = await db
        .update(requestsTable)
        .set({ pledge_status: "defaulted" })
        .where(and(eq(requestsTable.id, req.id), ...eligibility))
        .returning({ id: requestsTable.id });

      // If zero rows were updated, another instance already processed this
      // row or it stopped being eligible — skip penalty either way.
      if (updated.length === 0) {
        logger.debug({ request_id: req.id }, "pledge-default: row already processed or no longer eligible — skipping");
        continue;
      }

      // Apply trust-score penalty only after winning the race
      await db
        .update(usersTable)
        .set({
          trust_score: sql`GREATEST(0, COALESCE(trust_score, 5.0) - 10)`,
          goodwill_score: sql`GREATEST(0, COALESCE(goodwill_score, 0) - 5)`,
        })
        .where(eq(usersTable.id, req.requester_id));

      // Fire push + email — mirrors pledge-worker.ts Step 6 so outcome is
      // identical regardless of which cron wins the 90-day race.
      // The atomic eligibility re-check above ensures only one worker
      // ever reaches this block for any given row.
      sendPushToUser(req.requester_id, {
        title: "💙 Pay It Forward — Pledge Update",
        body: `Your chosen pledge is overdue after ${PLEDGE_DEFAULT_DAYS / 365} years. Unpaid pledges may affect your trust score and existing request limits. Repay or request hardship review in Wallet; no card is charged automatically.`,
        urgency: "normal",
        notifType: "wallet" as const,
      }).catch(err => logger.warn({ err, requester_id: req.requester_id }, "sendPushToUser (pledge-default): non-critical side effect failed — continuing"));

      // Look up requester email for mailer — fire-and-forget, never throws
      db.select({ email: usersTable.email, name: usersTable.name })
        .from(usersTable)
        .where(eq(usersTable.id, req.requester_id))
        .limit(1)
        .then(([requester]) => {
          if (!requester?.email) return;
          import("./mailer.js")
            .then(({ sendAlertEmail }) =>
              sendAlertEmail({
                to: requester.email,
                subject: "Your Pay It Forward pledge has been defaulted",
                title: "Pay It Forward pledge defaulted",
                body: [
                  `Hi ${requester.name ?? "neighbor"},`,
                  "",
                  `Your Pay It Forward pledge has been marked as overdue after ${PLEDGE_DEFAULT_DAYS / 365} years without repayment.`,
                  "Unpaid pledges affect your trust score, and multiple unpaid pledges may count toward existing request limits.",
                  "",
                  "Repayments are manual through your Niakofa Wallet; no card is charged automatically.",
                  "You can also submit a hardship request for review.",
                ].join("\n"),
                ctaText: "Open My Wallet",
                ctaUrl: `${process.env["APP_URL"] ?? "https://www.niakofa.com"}/wallet`,
              }).catch(err => logger.warn({ err }, "sendAlertEmail (pledge-default): non-critical side effect failed — continuing"))
            )
            .catch(err => logger.warn({ err }, "sendAlertEmail (pledge-default): non-critical side effect failed — continuing"));
        })
        .catch(err => logger.warn({ err }, "pledge-default: email lookup failed — continuing"));

      logger.info(
        { request_id: req.id, requester_id: req.requester_id, days: PLEDGE_DEFAULT_DAYS },
        "pledge-default: pledge defaulted, trust score penalized, notification dispatched"
      );
    } catch (err) {
      logger.error({ err, request_id: req.id }, "pledge-default: failed to process row");
    }
  }
}

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

/** Start the pledge default worker. Runs every 12 hours. */
export function startPledgeDefaultWorker(): () => void {
  processPledgeDefaults().then(() => workerRan("pledge-defaults", true)).catch(() => { workerRan("pledge-defaults", false); });
  const interval = setInterval(() => {
    processPledgeDefaults().then(() => workerRan("pledge-defaults", true)).catch(() => { workerRan("pledge-defaults", false); });
  }, TWELVE_HOURS_MS);

  logger.info({ intervalMs: TWELVE_HOURS_MS, grace_days: PLEDGE_DEFAULT_DAYS }, "scheduler: pledge default worker started");

  return () => {
    clearInterval(interval);
    logger.info("scheduler: pledge default worker stopped");
  };
}

/** Start the Pay-It-Forward repayment nudge worker. Runs every 6 hours. */
export function startPifNudgeWorker(): () => void {
  processPifNudges().then(() => workerRan("pif-nudge", true)).catch(() => { workerRan("pif-nudge", false); });
  const interval = setInterval(() => {
    processPifNudges().then(() => workerRan("pif-nudge", true)).catch(() => { workerRan("pif-nudge", false); });
  }, SIX_HOURS_MS);

  logger.info({ intervalMs: SIX_HOURS_MS, windows: PIF_NUDGE_WINDOWS }, "scheduler: PIF nudge worker started");

  return () => {
    clearInterval(interval);
    logger.info("scheduler: PIF nudge worker stopped");
  };
}

/** Start the scheduled payment reminder worker. Returns a cleanup function. */
export function startScheduledPaymentReminder(): () => void {
  // Run once immediately on server start, then every 6 hours
  processScheduledReminders().then(() => workerRan("payment-reminder", true)).catch(() => { workerRan("payment-reminder", false); });
  const interval = setInterval(() => {
    processScheduledReminders().then(() => workerRan("payment-reminder", true)).catch(() => { workerRan("payment-reminder", false); });
  }, SIX_HOURS_MS);

  logger.info({ intervalMs: SIX_HOURS_MS }, "scheduler: scheduled payment reminder worker started");

  return () => {
    clearInterval(interval);
    logger.info("scheduler: scheduled payment reminder worker stopped");
  };
}

// ── Cashout Reconciliation Cron ───────────────────────────────────────────────
// Runs every 10 minutes. Scans wallet_cashouts for stuck rows.
//
// CRITICAL INVARIANT: we NEVER auto-refund based solely on stripe_transfer_id
// IS NULL. A NULL means "we didn't record the transfer ID", not "Stripe didn't
// send the money". The server could crash between the Stripe API call succeeding
// and the DB write recording the transfer ID.
//
// Instead, for every stale row we perform an authoritative Stripe probe:
//   1. Attempt stripe.transfers.create with the SAME idempotency key (`cashout-${id}`).
//      Stripe deduplicates by key and returns the original response:
//        • Returns transfer object → Stripe DID process it → record + mark 'completed'.
//        • Returns definitive error → Stripe definitively rejected → safe to refund.
//        • Returns ambiguous error (timeout/connection) → mark 'reconciliation_required'.
//   2. If stripe_account_id is missing (schema gap) → can't probe → mark 'reconciliation_required'.
//
// 'reconciliation_required' rows are never auto-refunded — they require operator review.

const TEN_MINUTES_MS = 10 * 60 * 1000;
const STALE_FAILED_HOURS = 24;   // 'failed' rows older than this get probed
const STALE_PENDING_HOURS = 2;   // 'pending' rows older than this get probed

async function reconcileOneCashoutRow(
  row: typeof walletCashoutsTable.$inferSelect,
  stripe: Stripe
): Promise<void> {
  const { id: cashout_id, user_id, amount, stripe_account_id, state } = row;
  const amountCents = Math.round(amount * 100);

  // wallet_cashouts.user_id is nullable (ON DELETE SET NULL) — the account
  // that owned this cashout may have been deleted since it was created.
  // We can still probe/confirm the Stripe transfer, but we can never write a
  // wallet credit/debit or ledger entry against a null user_id (there's no
  // wallet left to credit), so treat it the same as a missing destination:
  // escalate for manual review instead of guessing.
  if (user_id == null) {
    logger.error(
      { cashout_id, state },
      "cashout-reconciliation: cashout's user_id is null (account deleted) — marking reconciliation_required"
    );
    await db
      .update(walletCashoutsTable)
      .set({ state: "reconciliation_required", notes: "Owning account was deleted — manual review required", updated_at: new Date() })
      .where(sql`${walletCashoutsTable.id} = ${cashout_id} AND ${walletCashoutsTable.state} IN ('pending', 'failed')`);
    return;
  }

  // Cannot probe without a destination — escalate for operator review
  if (!stripe_account_id) {
    logger.error(
      { cashout_id, state },
      "cashout-reconciliation: missing stripe_account_id — marking reconciliation_required"
    );
    await db
      .update(walletCashoutsTable)
      .set({ state: "reconciliation_required", notes: "Missing stripe_account_id — manual review required", updated_at: new Date() })
      .where(sql`${walletCashoutsTable.id} = ${cashout_id} AND ${walletCashoutsTable.state} IN ('pending', 'failed')`);
    return;
  }

  let transfer: Stripe.Transfer;
  try {
    // Re-issue with same idempotency key — Stripe returns the original transfer
    // if one was created, or creates a new one if it never ran. Either way, if
    // this call succeeds, money IS going to the helper.
    transfer = await stripe.transfers.create(
      buildCashoutTransferParams({
        cashout_id,
        user_id,
        stripe_account_id,
        amount_cents: amountCents,
      }),
      { idempotencyKey: cashoutIdempotencyKey(cashout_id) }
    );
  } catch (stripeErr: unknown) {
    if (isAmbiguousStripeError(stripeErr)) {
      // Network/timeout — cannot determine outcome. Do NOT refund.
      logger.warn(
        { cashout_id, stripeErr },
        "cashout-reconciliation: ambiguous Stripe error during probe — marking reconciliation_required, NO auto-refund"
      );
      await db
        .update(walletCashoutsTable)
        .set({
          state: "reconciliation_required",
          notes: `Ambiguous Stripe probe: ${stripeErr instanceof Error ? stripeErr.message : String(stripeErr)}`,
          updated_at: new Date(),
        })
        .where(sql`${walletCashoutsTable.id} = ${cashout_id} AND ${walletCashoutsTable.state} IN ('pending', 'failed')`);
      return;
    }

    // Definitive Stripe rejection (bad destination, invalid account, etc.) — safe to refund.
    logger.warn(
      { cashout_id, stripeErr },
      "cashout-reconciliation: Stripe definitively rejected — refunding wallet"
    );
    try {
      await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(walletCashoutsTable)
          .set({
            state: "permanently_failed",
            notes: `Cron: Stripe definitively rejected — ${stripeErr instanceof Error ? stripeErr.message : String(stripeErr)}`,
            updated_at: new Date(),
          })
          .where(
            // State guard: only act on rows we expect; concurrent updates will
            // produce 0 rows and skip the balance change.
            sql`${walletCashoutsTable.id} = ${cashout_id}
              AND ${walletCashoutsTable.state} IN ('pending', 'failed')
              AND ${walletCashoutsTable.stripe_transfer_id} IS NULL`
          )
          .returning({ id: walletCashoutsTable.id });
        if (!updated) return; // Another path already resolved this row

        await tx
          .update(usersTable)
          .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} + ${amount}` })
          .where(eq(usersTable.id, user_id));

        await tx.insert(transactionsTable).values({
          user_id,
          type: "goodwill" as const,
          amount,
          description: `Cashout refunded by reconciliation cron (Stripe definitively rejected)`,
        });
      });
    } catch (refundErr) {
      logger.error({ refundErr, cashout_id }, "cashout-reconciliation: refund DB write failed — MANUAL RECONCILIATION REQUIRED");
    }
    return;
  }

  // ── Stripe returned a transfer → money is in flight or already sent ─────────
  // Record the transfer ID and mark completed. No balance change (wallet was
  // already decremented in Phase 1).
  logger.info(
    { cashout_id, transfer_id: transfer.id },
    "cashout-reconciliation: Stripe probe confirmed transfer — marking completed"
  );
  try {
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(walletCashoutsTable)
        .set({
          state: "completed",
          stripe_transfer_id: transfer.id,
          notes: "Reconciled by cron — transfer confirmed via idempotency-key probe",
          updated_at: new Date(),
        })
        .where(sql`${walletCashoutsTable.id} = ${cashout_id} AND ${walletCashoutsTable.state} IN ('pending', 'failed')`)
        .returning({ id: walletCashoutsTable.id });
      if (!updated) return;

      // Write ledger entry for audit trail (balance was already decremented)
      await tx.insert(transactionsTable).values({
        user_id,
        type: "payout_sent" as const,
        amount: -amount,
        description: `[Cron-reconciled] Goodwill Fund cashout via Stripe (${transfer.id})`,
      });
    });
  } catch (dbErr) {
    logger.error(
      { dbErr, cashout_id, transfer_id: transfer.id },
      "cashout-reconciliation: DB update failed after confirmed transfer — transfer DID go through; manual row fix needed"
    );
  }
}

async function processCashoutReconciliation(): Promise<void> {
  const STRIPE_SECRET_KEY = getStripeSecretKey();
  if (!STRIPE_SECRET_KEY) {
    logger.debug("cashout-reconciliation: STRIPE_SECRET_KEY not configured — skipping run");
    return;
  }
  const stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion });

  const now = new Date();

  // ── 1. Stale 'failed' rows ──────────────────────────────────────────────────
  const staleFailedCutoff = new Date(now.getTime() - STALE_FAILED_HOURS * 60 * 60 * 1000);
  let staleFailed: (typeof walletCashoutsTable.$inferSelect)[] = [];
  try {
    staleFailed = await db
      .select()
      .from(walletCashoutsTable)
      .where(
        sql`${walletCashoutsTable.state} = 'failed'
          AND ${walletCashoutsTable.created_at} < ${staleFailedCutoff}
          AND ${walletCashoutsTable.stripe_transfer_id} IS NULL`
      )
      .limit(20);
  } catch (err) {
    logger.error({ err }, "cashout-reconciliation: query failed — skipping");
    return;
  }

  for (const row of staleFailed) {
    logger.warn(
      { cashout_id: row.id, user_id: row.user_id, age_hours: STALE_FAILED_HOURS },
      "cashout-reconciliation: stale failed row — probing Stripe"
    );
    await reconcileOneCashoutRow(row, stripe).catch((err: unknown) =>
      logger.error({ err, cashout_id: row.id }, "cashout-reconciliation: reconcileOneCashoutRow threw unexpectedly")
    );
  }

  // ── 2. Stale 'pending' rows ─────────────────────────────────────────────────
  const stalePendingCutoff = new Date(now.getTime() - STALE_PENDING_HOURS * 60 * 60 * 1000);
  let stalePending: (typeof walletCashoutsTable.$inferSelect)[] = [];
  try {
    stalePending = await db
      .select()
      .from(walletCashoutsTable)
      .where(
        sql`${walletCashoutsTable.state} = 'pending'
          AND ${walletCashoutsTable.created_at} < ${stalePendingCutoff}
          AND ${walletCashoutsTable.stripe_transfer_id} IS NULL`
      )
      .limit(20);
  } catch (err) {
    logger.error({ err }, "cashout-reconciliation: pending query failed — skipping");
    return;
  }

  for (const row of stalePending) {
    logger.warn(
      { cashout_id: row.id, user_id: row.user_id, age_hours: STALE_PENDING_HOURS },
      "cashout-reconciliation: stale pending row — probing Stripe"
    );
    await reconcileOneCashoutRow(row, stripe).catch((err: unknown) =>
      logger.error({ err, cashout_id: row.id }, "cashout-reconciliation: reconcileOneCashoutRow threw unexpectedly")
    );
  }

  // ── 3. Alert on 'reconciliation_required' rows ──────────────────────────────
  // These are never auto-resolved. Log every run so operators can see them.
  let reconRequired: (typeof walletCashoutsTable.$inferSelect)[] = [];
  try {
    reconRequired = await db
      .select()
      .from(walletCashoutsTable)
      .where(sql`${walletCashoutsTable.state} = 'reconciliation_required'`)
      .limit(50);
  } catch (error) {
    logHandledFailure("scheduler.cashout-reconciliation-query", error);
  }

  if (reconRequired.length > 0) {
    logger.warn(
      { count: reconRequired.length, ids: reconRequired.map(r => r.id) },
      "cashout-reconciliation: OPERATOR ACTION REQUIRED — rows in reconciliation_required state (ambiguous Stripe outcome — verify via Stripe dashboard before refunding)"
    );
  }
}

/** Start the cashout reconciliation cron. Runs every 10 minutes. Returns a cleanup function. */
export function startCashoutReconciliation(): () => void {
  processCashoutReconciliation().then(() => workerRan("cashout-recon", true)).catch((err: unknown) => {
    logger.error({ err }, "cashout-reconciliation: startup run failed");
    workerRan("cashout-recon", false);
  });
  const interval = setInterval(() => {
    processCashoutReconciliation().then(() => workerRan("cashout-recon", true)).catch((err: unknown) => {
      logger.error({ err }, "cashout-reconciliation: scheduled run failed");
      workerRan("cashout-recon", false);
    });
  }, TEN_MINUTES_MS);

  logger.info({ intervalMs: TEN_MINUTES_MS }, "cashout-reconciliation: cron started");

  return () => {
    clearInterval(interval);
    logger.info("cashout-reconciliation: cron stopped");
  };
}

// ─── NET30 Invoice Reminder Worker ──────────────────────────────────────────
// Runs daily. Finds civic invoices that are pending and due within 7 days,
// then sends a push notification reminder to the sponsoring government entity.
// This addresses the gap: sponsors need advance notice before their NET30 due
// date so nothing slips through the cracks.

const _net30ReminderSent = new Set<string>(); // in-memory dedup (per restart)

async function processNet30InvoiceReminders(): Promise<void> {
  const { db: dbI, civicInvoicesTable: ciTable, civicNeedsTable: cnTable, governmentSponsorsTable: gsTable } = await import("@workspace/db");
  const { and: andI, eq: eqI, sql: sqlI, lte: lteI, gte: gteI } = await import("drizzle-orm");

  const now = new Date();
  const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  let upcoming: { invoice_id: number; due_date: string; amount: string; need_title: string; sponsor_user_id: number; entity_name: string }[] = [];
  try {
    upcoming = await dbI
      .select({
        invoice_id: ciTable.id,
        due_date:   ciTable.due_date,
        amount:     ciTable.amount,
        need_title: cnTable.title,
        sponsor_user_id: gsTable.submitted_by_user_id,
        entity_name: gsTable.entity_name,
      })
      .from(ciTable)
      .innerJoin(cnTable, eqI(ciTable.civic_need_id, cnTable.id))
      .innerJoin(gsTable, eqI(cnTable.government_sponsor_id, gsTable.id))
      .where(
        andI(
          eqI(ciTable.status, "pending"),
          // Due within the next 7 days
          lteI(sqlI`${ciTable.due_date}::date`, sevenDaysFromNow),
          // Not already overdue (reminder, not dunning)
          gteI(sqlI`${ciTable.due_date}::date`, now),
        )
      )
      .limit(50);
  } catch (err) {
    logger.error({ err }, "net30-reminder: query failed");
    return;
  }

  if (upcoming.length === 0) return;
  logger.info({ count: upcoming.length }, "net30-reminder: sending invoice reminders");

  for (const row of upcoming) {
    const key = `${row.invoice_id}`;
    if (_net30ReminderSent.has(key)) continue;
    _net30ReminderSent.add(key);

    const dueDateLabel = new Date(row.due_date).toLocaleDateString("en-US", {
      month: "long", day: "numeric", year: "numeric",
    });
    const daysUntilDue = Math.ceil((new Date(row.due_date).getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

    try {
      await sendPushToUser(row.sponsor_user_id, {
        title: "📋 Invoice Due Soon — Niakofa",
        body: `Your invoice for "${row.need_title}" (${Number(row.amount).toFixed(2)}) is due in ${daysUntilDue} day${daysUntilDue !== 1 ? "s" : ""} on ${dueDateLabel}.`,
        urgency: "normal",
        notifType: "wallet" as const,
      });
      logger.info({ invoice_id: row.invoice_id, due_date: row.due_date, days: daysUntilDue }, "net30-reminder: reminder sent");
    } catch (error) {
      logHandledFailure("scheduler.net30-reminder", error);
    }
  }
}

/** Start the NET30 invoice reminder worker. Runs daily. Returns a cleanup function. */
export function startNet30InvoiceReminderWorker(): () => void {
  // First run after 2 min startup delay so DB is fully ready
  const startupDelay = setTimeout(() => {
    processNet30InvoiceReminders().then(() => workerRan("net30-invoices", true)).catch((err: unknown) => {
      logger.error({ err }, "net30-reminder: startup run failed");
      workerRan("net30-invoices", false);
    });
  }, 2 * 60 * 1000);

  const interval = setInterval(() => {
    processNet30InvoiceReminders().then(() => workerRan("net30-invoices", true)).catch((err: unknown) => {
      logger.error({ err }, "net30-reminder: daily run failed");
      workerRan("net30-invoices", false);
    });
  }, ONE_DAY_MS);

  logger.info({ intervalMs: ONE_DAY_MS }, "net30-reminder: daily reminder worker started");

  return () => {
    clearTimeout(startupDelay);
    clearInterval(interval);
    logger.info("net30-reminder: worker stopped");
  };
}
