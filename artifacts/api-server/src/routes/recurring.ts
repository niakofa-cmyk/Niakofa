/**
 * Recurring Request Subscriptions
 *
 * Lets users schedule repeating help requests (e.g. "grocery pickup every Tuesday").
 * The scheduler worker fires these at the right time and posts them to the open pool.
 */
import { isFeatureEnabled } from "../lib/launch-flags";
import { Router } from "express";
import { isHelperAvailableNow } from "../lib/matching";
import { fuzzHelperCoords } from "../lib/helper-tracking";
import { requireAuth, requireApproved } from "../middlewares/auth";
import { db, recurringRequestsTable, requestsTable, usersTable, helperAvailabilityTable, userSettingsTable } from "@workspace/db";
import { eq, and, or, desc, lte, inArray, ne, sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import { getUnrestrictedPoolBalance, isPoolEnabled, getGuaranteedMinimum, getPoolBalance, getPoolReservePolicy, getHourlyMinimumRate } from "../lib/community-pool";
import { findOutstandingPifFront, PIF_IN_FLIGHT_STATUSES } from "../lib/pif-outstanding-front";
import { evaluatePifWeeklyCap, PIF_WEEKLY_WINDOW_DAYS, sumPifFrontsInWindow } from "../lib/pif-weekly-cap";
import { evaluatePifFrontThrottle, pifRequiredReserveDollars } from "../lib/pif-pool-health-throttle";
import { checkPifReserve } from "../lib/pool-reserve";
import { resolvePifAmounts } from "../lib/request-pif-amounts";
import { withPifReserveLock } from "../lib/pif-reserve-lock";
import { isSensitiveCategory } from "@workspace/trust-tiers";
import { computeNextFireAt, TIME_OF_DAY_PATTERN } from "../lib/recurring-schedule";
import { RecurringPayAmount } from "../lib/money-amounts";
import { PIF_FRONT_CAP } from "../lib/request-create-validation";
import { CURRENT_TOS_VERSION } from "../lib/tos-waiver";
import { moderateRequestText, moderationStorage, isHeldRequestModeration } from "../lib/post-moderation";
import { recordContentModerationEvent } from "../lib/content-moderation-audit";
import { recurringOwnerMayFire } from "../lib/recurring-owner-gate";
import { blockedAuthorExclusion } from "../lib/user-blocks";

export { computeNextFireAt };
import { z } from "zod";

const router = Router();

// ── Validation ─────────────────────────────────────────────────────────────────

const createRecurringSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().max(500).optional(),
  // Full 29-category help taxonomy (category columns are text). The old
  // 13-value list rejected 16 categories the recurring UI offers
  // (childcare, yard_work, cleaning, tutoring, ...), so those recurring
  // requests always failed with 400. Sensitive categories remain
  // claim-gated to verified helpers at claim time.
  category: z.enum(["groceries", "transportation", "errands", "home_repair", "medical", "emergency", "other", "stock_shelves", "event_setup", "delivery_run", "tech_support", "local_farm", "food_pantry", "moving_labor", "pet_care", "childcare", "senior_care", "yard_work", "tutoring", "cleaning", "meal_prep", "paperwork", "business_services", "legal_aid", "financial_coaching", "job_assistance", "language_help", "mental_health_peer", "technology_help"]).default("other"),
  payment_type: z.enum(["immediate", "pay_it_forward", "goodwill"]).default("goodwill"),
  pay_it_forward_amount: RecurringPayAmount.optional(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  neighborhood: z.string().max(80).optional(),
  recurrence: z.enum(["daily", "weekly", "monthly"]).default("weekly"),
  day_of_week: z.number().int().min(0).max(6).optional(),
  time_of_day: z.string().regex(TIME_OF_DAY_PATTERN).default("09:00"),
});

const updateRecurringSchema = z.object({
  active: z.boolean().optional(),
  title: z.string().trim().min(3).max(120).optional(),
  description: z.string().max(500).optional(),
  recurrence: z.enum(["daily", "weekly", "monthly"]).optional(),
  day_of_week: z.number().int().min(0).max(6).optional(),
  time_of_day: z.string().regex(TIME_OF_DAY_PATTERN).optional(),
});

// ── Routes ─────────────────────────────────────────────────────────────────────

// GET /recurring — list the current user's recurring requests
router.get("/recurring", requireAuth, async (req, res) => {
  const userId = req.authenticatedUserId!;
  try {
    const rows = await db
      .select()
      .from(recurringRequestsTable)
      .where(eq(recurringRequestsTable.user_id, userId))
      .orderBy(desc(recurringRequestsTable.created_at));
    return res.json(rows);
  } catch (err) {
    logger.error({ err, userId }, "recurring: failed to list");
    return res.status(500).json({ error: "Failed to load recurring requests" });
  }
});

// POST /recurring — create a new recurring request subscription
router.post("/recurring", requireAuth, requireApproved, async (req, res) => {
  const userId = req.authenticatedUserId!;

  // BUG-H08: Only approved users may create recurring requests.
  // Pending/denied users could otherwise auto-fire requests at scale.
  const [userRow] = await db
    .select({ approval_status: usersTable.approval_status })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (userRow?.approval_status && userRow.approval_status !== "approved") {
    return res.status(403).json({ error: "Your account must be approved before creating recurring requests" });
  }

  const parsed = createRecurringSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid input", details: parsed.error.issues });
  }

  const data = parsed.data;
  const moderation = moderateRequestText(data.title, data.description ?? "");
  if (moderation.blocked) {
    await recordContentModerationEvent({
      contentType: "recurring_request",
      actorUserId: userId,
      decision: "blocked",
      reason: moderation.reason,
    });
    return res.status(422).json({ error: "This recurring request cannot be accepted.", moderation_status: "blocked" });
  }
  const storedModeration = moderationStorage(moderation);

  // Paid recurring types must carry an amount: pay_it_forward_amount doubles
  // as the amount due (same convention as POST /requests). Without it an
  // immediate occurrence fired open with nothing to charge and a PIF
  // occurrence skipped the funded-reserve gate — helpers dispatched on a
  // payment promise with no amount behind it.
  if (data.payment_type !== "goodwill" && !(data.pay_it_forward_amount && data.pay_it_forward_amount >= 1)) {
    return res.status(400).json({
      error: "Enter an amount of at least $1 for Immediate Payment or Pay It Forward recurring requests, or choose Goodwill.",
    });
  }

  // PIF front cap (PIF waterfall, adopted 2026-12-30): every occurrence a
  // PIF subscription fires fronts the pool, so the subscription amount
  // must satisfy the same $30 per-request front cap POST /requests
  // enforces — otherwise recurring PIF would bypass the cap entirely.
  if (
    data.payment_type === "pay_it_forward" &&
    (data.pay_it_forward_amount ?? 0) > PIF_FRONT_CAP
  ) {
    return res.status(400).json({
      error:
        `Pay It Forward fronts are capped at $${PIF_FRONT_CAP} per request — the Community Pool fronts at most $${PIF_FRONT_CAP} at a time. ` +
        "Lower the amount, or choose Immediate Payment for a larger recurring amount.",
      code: "pif_front_cap_exceeded",
    });
  }

  // ToS waiver gate, mirroring POST /requests: a recurring subscription in a
  // sensitive category auto-posts requests in that category, so it must not
  // bypass the liability-waiver acceptance normal posting requires.
  // CURRENT_TOS_VERSION lives in lib/tos-waiver (keep in sync with WaiverModal.tsx).
  if (isSensitiveCategory(data.category)) {
    const [requesterRow] = await db
      .select({
        tos_waiver_accepted_at: usersTable.tos_waiver_accepted_at,
        tos_waiver_version: usersTable.tos_waiver_version,
      })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    if (!requesterRow?.tos_waiver_accepted_at || requesterRow.tos_waiver_version !== CURRENT_TOS_VERSION) {
      return res.status(400).json({
        error:
          "You must accept the community liability waiver before scheduling a recurring request in this category. " +
          "Please complete the waiver in the app before submitting.",
        requires_tos_waiver: true,
        category: data.category,
      });
    }
  }

  const next_fire_at = computeNextFireAt(
    data.recurrence,
    data.day_of_week ?? null,
    data.time_of_day,
  );

  try {
    const [row] = await db.insert(recurringRequestsTable).values({
      user_id: userId,
      title: data.title,
      description: data.description ?? null,
      moderation_status: storedModeration.moderation_status,
      moderation_reason: storedModeration.moderation_reason,
      category: data.category,
      payment_type: data.payment_type,
      pay_it_forward_amount: data.payment_type === "goodwill" ? null : data.pay_it_forward_amount ?? null,
      lat: data.lat,
      lng: data.lng,
      neighborhood: data.neighborhood ?? null,
      recurrence: data.recurrence,
      day_of_week: data.day_of_week ?? null,
      time_of_day: data.time_of_day,
      next_fire_at,
      active: true,
    }).returning();

    await recordContentModerationEvent({
      contentType: "recurring_request",
      contentId: row.id,
      actorUserId: userId,
      decision: moderation.decision,
      reason: storedModeration.moderation_reason,
    });
    logger.info({ id: row?.id, userId, recurrence: data.recurrence }, "recurring: created");
    return res.status(201).json(row);
  } catch (err) {
    logger.error({ err, userId }, "recurring: failed to create");
    return res.status(500).json({ error: "Failed to create recurring request" });
  }
});

// PATCH /recurring/:id — toggle active, update schedule
router.patch("/recurring/:id", requireAuth, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const id = parseInt(String(req.params["id"]), 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const parsed = updateRecurringSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid input", details: parsed.error.issues });
  }

  try {
    const [existing] = await db
      .select()
      .from(recurringRequestsTable)
      .where(and(eq(recurringRequestsTable.id, id), eq(recurringRequestsTable.user_id, userId)))
      .limit(1);

    if (!existing) return res.status(404).json({ error: "Not found" });

    const updates: Partial<typeof recurringRequestsTable.$inferInsert> = {};
    const { active, title, description, recurrence, day_of_week, time_of_day } = parsed.data;

    if (active !== undefined) updates.active = active;
    if (title !== undefined) updates.title = title;
    if (description !== undefined) updates.description = description;
    if (title !== undefined || description !== undefined) {
      const moderation = moderateRequestText(
        title ?? existing.title,
        description ?? existing.description ?? "",
      );
      if (moderation.blocked) {
        await recordContentModerationEvent({
          contentType: "recurring_request",
          contentId: existing.id,
          actorUserId: userId,
          decision: "blocked",
          reason: moderation.reason,
        });
        return res.status(422).json({ error: "This edit cannot be accepted.", moderation_status: "blocked" });
      }
      if (!isHeldRequestModeration(existing) || moderation.hold) {
        const stored = moderationStorage(moderation);
        updates.moderation_status = stored.moderation_status;
        updates.moderation_reason = stored.moderation_reason;
      }
    }
    if (recurrence !== undefined) updates.recurrence = recurrence;
    if (day_of_week !== undefined) updates.day_of_week = day_of_week;
    if (time_of_day !== undefined) updates.time_of_day = time_of_day;

    if (recurrence !== undefined || day_of_week !== undefined || time_of_day !== undefined) {
      updates.next_fire_at = computeNextFireAt(
        updates.recurrence ?? existing.recurrence,
        updates.day_of_week ?? existing.day_of_week,
        updates.time_of_day ?? existing.time_of_day,
      );
    }

    const [updated] = await db
      .update(recurringRequestsTable)
      .set(updates)
      .where(and(eq(recurringRequestsTable.id, id), eq(recurringRequestsTable.user_id, userId)))
      .returning();

    if (title !== undefined || description !== undefined) {
      const moderation = moderateRequestText(
        title ?? existing.title,
        description ?? existing.description ?? "",
      );
      await recordContentModerationEvent({
        contentType: "recurring_request",
        contentId: existing.id,
        actorUserId: userId,
        decision: isHeldRequestModeration(existing) && moderation.decision === "live"
          ? "held"
          : moderation.decision,
        reason: updated?.moderation_reason ?? moderation.reason,
      });
    }
    logger.info({ id, userId }, "recurring: updated");
    return res.json(updated);
  } catch (err) {
    logger.error({ err, id, userId }, "recurring: failed to update");
    return res.status(500).json({ error: "Failed to update recurring request" });
  }
});

// DELETE /recurring/:id — remove a recurring request subscription
router.delete("/recurring/:id", requireAuth, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const id = parseInt(String(req.params["id"]), 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  try {
    const deleted = await db
      .delete(recurringRequestsTable)
      .where(and(eq(recurringRequestsTable.id, id), eq(recurringRequestsTable.user_id, userId)))
      .returning();

    if (!deleted.length) return res.status(404).json({ error: "Not found" });
    logger.info({ id, userId }, "recurring: deleted");
    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err, id, userId }, "recurring: failed to delete");
    return res.status(500).json({ error: "Failed to delete" });
  }
});


// GET /recurring/matched-helpers — Phase 10F
// Returns helpers whose recurring availability overlaps with the calling
// user's recurring request schedule. Surfaces repeat-requester → repeat-helper
// pairings so the community builds lasting relationships.
//
// Query params:
//   category  (optional) — filter helpers whose skills cover this category
//   lat + lng (optional) — sort by distance (requires both)
//   limit     (optional, default 10, max 50)
router.get("/recurring/matched-helpers", requireAuth, requireApproved, async (req, res) => {
  // BUG FIX: req.user is never set anywhere in api-server (only req.authenticatedUserId
  // is), so this route threw a TypeError on every single call. Matches the pattern
  // used by every other route in this file.
  const userId = req.authenticatedUserId!;
  const { category, lat, lng, limit: limitStr } = req.query as Record<string, string | undefined>;
  const limit = Math.min(parseInt(limitStr ?? "10", 10) || 10, 50);

  // 1. Load the requesting user's recurring requests to get their schedule
  const myRecurring = await db
    .select({
      day_of_week: recurringRequestsTable.day_of_week,
      time_of_day: recurringRequestsTable.time_of_day,
      category: recurringRequestsTable.category,
    })
    .from(recurringRequestsTable)
    .where(and(
      eq(recurringRequestsTable.user_id, userId),
      eq(recurringRequestsTable.active, true)
    ));

  if (myRecurring.length === 0) {
    return res.json({ helpers: [], message: "No active recurring requests found" });
  }

  // 2. Find helpers who have availability on the same days
  const myDays = [...new Set(myRecurring.map((r: (typeof myRecurring)[number]) => r.day_of_week).filter((d: number | null): d is number => d !== null))];

  const availableWindows = myDays.length > 0
    ? await db
        .select({
          user_id: helperAvailabilityTable.user_id,
          day_of_week: helperAvailabilityTable.day_of_week,
          start_min: helperAvailabilityTable.start_min,
          end_min: helperAvailabilityTable.end_min,
        })
        .from(helperAvailabilityTable)
        .where(inArray(helperAvailabilityTable.day_of_week, myDays.map(d => d as unknown as number & { __brand: "smallint" })))
    : await db
        .select({
          user_id: helperAvailabilityTable.user_id,
          day_of_week: helperAvailabilityTable.day_of_week,
          start_min: helperAvailabilityTable.start_min,
          end_min: helperAvailabilityTable.end_min,
        })
        .from(helperAvailabilityTable);

  if (availableWindows.length === 0) {
    return res.json({ helpers: [], message: "No helpers with matching availability found" });
  }

  // 3. Group windows by helper
  const windowsByHelper = new Map<number, typeof availableWindows>();
  for (const w of availableWindows) {
    const existing = windowsByHelper.get(w.user_id) ?? [];
    existing.push(w);
    windowsByHelper.set(w.user_id, existing);
  }

  // 4. Check overlap: helper must cover at least one of the requester's time slots
  const myTimeSlotsMin = myRecurring
    .filter((r: (typeof myRecurring)[number]) => r.day_of_week !== null && r.time_of_day)
    .map((r: (typeof myRecurring)[number]) => {
      const [h, m] = (r.time_of_day ?? "09:00").split(":").map(Number);
      return { day: r.day_of_week as number, min: h * 60 + m };
    });

  const matchedHelperIds: number[] = [];
  for (const [helperId, windows] of windowsByHelper.entries()) {
    const overlaps = myTimeSlotsMin.some((slot: { day: number; min: number }) =>
      windows.some((w: { day_of_week: number | null; start_min: number | null; end_min: number | null }) =>
        w.day_of_week === slot.day &&
        w.start_min !== null && w.end_min !== null &&
        w.start_min <= slot.min &&
        w.end_min > slot.min
      )
    );
    if (overlaps) matchedHelperIds.push(helperId);
  }

  if (matchedHelperIds.length === 0) {
    return res.json({ helpers: [], message: "No helpers with overlapping time slots" });
  }

  const visibleLocationRows = await db
    .select({ user_id: userSettingsTable.user_id })
    .from(userSettingsTable)
    .where(and(
      inArray(userSettingsTable.user_id, matchedHelperIds.slice(0, 200)),
      eq(userSettingsTable.privacy_live_location, true),
      eq(userSettingsTable.privacy_profile_visible, true),
    ));
  const visibleLocationIds = new Set(visibleLocationRows.map((row) => row.user_id));
  const eligibleHelperIds = matchedHelperIds.filter((id) => visibleLocationIds.has(id));
  if (eligibleHelperIds.length === 0) {
    return res.json({ helpers: [], message: "No helpers with visible live locations" });
  }

  // 5. Load helper profiles
  const helpers = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      avatar_url: usersTable.avatar_url,
      trust_score: usersTable.trust_score,
      help_count: usersTable.help_count,
      helper_bio: usersTable.helper_bio,
      helper_skills: usersTable.helper_skills,
      identity_verified: usersTable.identity_verified,
      lat: usersTable.lat,
      lng: usersTable.lng,
      city: usersTable.city,
    })
    .from(usersTable)
    .where(and(
      eq(usersTable.is_helper, true),
      eq(usersTable.helper_mode_active, true),
      eq(usersTable.approval_status, "approved"),
      eq(usersTable.helper_status, "approved"),
      eq(usersTable.is_suspended, false),
      eq(usersTable.deletion_status, "active"),
      // A blocked pair (either direction) must not surface here: the payload
      // carries name, bio, skills, city, fuzzed distance, and availability,
      // and claim/matching into a session is already barred for the pair.
      // The caller is never their own matched helper either.
      ne(usersTable.id, userId),
      blockedAuthorExclusion(userId, usersTable.id),
      inArray(usersTable.id, eligibleHelperIds.slice(0, 200))
    ));

  // 6. Filter by category skill match if requested
  let filtered = helpers;
  if (category) {
    filtered = helpers.filter((h: (typeof helpers)[number]) => {
      const skills = (h.helper_skills ?? []).map((s: string) => s.toLowerCase().replace(/\s+/g, "_"));
      return skills.some((s: string) =>
        s.includes(category.replace(/_/g, " ")) ||
        category.replace(/_/g, " ").includes(s)
      );
    });
    // Fall back to all matched helpers if no skill match
    if (filtered.length === 0) filtered = helpers;
  }

  // 7. Sort by distance if lat/lng provided, else by trust_score desc
  const userLat = lat ? parseFloat(lat) : null;
  const userLng = lng ? parseFloat(lng) : null;

  // Availability windows are wall-clock in each helper's timezone; evaluate
  // "available now" there, not on the UTC server clock.
  const tzRows = filtered.length > 0
    ? await db.select({ user_id: userSettingsTable.user_id, timezone: userSettingsTable.availability_timezone })
        .from(userSettingsTable)
        .where(inArray(userSettingsTable.user_id, filtered.map((h) => h.id)))
    : [];
  const timezoneByHelper = new Map(tzRows.map((r) => [r.user_id, r.timezone]));

  const scored = filtered.map((h: (typeof filtered)[number]) => {
    let distanceMiles: number | null = null;
    if (userLat !== null && userLng !== null && h.lat !== null && h.lng !== null) {
      const { lat: fuzzyLat, lng: fuzzyLng } = fuzzHelperCoords(h.lat, h.lng, h.id);
      const R = 3958.8;
      const dLat = ((fuzzyLat - userLat) * Math.PI) / 180;
      const dLng = ((fuzzyLng - userLng) * Math.PI) / 180;
      const a = Math.sin(dLat/2)**2 +
        Math.cos((userLat*Math.PI)/180) * Math.cos((fuzzyLat*Math.PI)/180) * Math.sin(dLng/2)**2;
      distanceMiles = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    }
    const availabilityWindows = windowsByHelper.get(h.id) ?? [];
    const isAvailableNow = isHelperAvailableNow(availabilityWindows, new Date(), timezoneByHelper.get(h.id));
    return {
      id: h.id,
      name: h.name,
      avatar_url: h.avatar_url,
      trust_score: isFeatureEnabled("REWARDS") ? h.trust_score : null,
      help_count: isFeatureEnabled("REWARDS") ? h.help_count : undefined,
      helper_bio: h.helper_bio,
      helper_skills: h.helper_skills,
      identity_verified: h.identity_verified,
      city: h.city,
      distance_miles: distanceMiles === null ? null : Math.round(distanceMiles * 10) / 10,
      is_available_now: isAvailableNow,
      availability_windows: availabilityWindows,
    };
  }).sort((a: { is_available_now: boolean; distance_miles: number | null; trust_score?: number | null }, b: { is_available_now: boolean; distance_miles: number | null; trust_score?: number | null }) => {
    // Available now first
    if (a.is_available_now !== b.is_available_now) return a.is_available_now ? -1 : 1;
    // Then by distance if we have it
    if (a.distance_miles !== null && b.distance_miles !== null) return a.distance_miles - b.distance_miles;
    // Finally by trust score
    return (b.trust_score ?? 0) - (a.trust_score ?? 0);
  });

  return res.json({ helpers: scored.slice(0, limit) });
});

export default router;

// ── Worker ─────────────────────────────────────────────────────────────────────

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export async function processRecurringRequests(): Promise<void> {
  const now = new Date();
  let due: (typeof recurringRequestsTable.$inferSelect)[] = [];

  try {
    due = await db
      .select()
      .from(recurringRequestsTable)
      .where(
        and(
          eq(recurringRequestsTable.active, true),
          lte(recurringRequestsTable.next_fire_at, now)
        )
      );
  } catch (err) {
    logger.error({ err }, "recurring-worker: failed to query due subscriptions");
    return;
  }

  if (!due.length) return;
  logger.info({ count: due.length }, "recurring-worker: firing subscriptions");

  const { sendPushToNearbyHelpers, sendPushToUser } = await import("../routes/push");

  for (const sub of due) {
    try {
      // Owner eligibility is re-checked at fire time, not only at creation:
      // an account suspended/banned/un-approved or pending deletion since
      // subscribing must not auto-post requests, push helpers, or reserve
      // pool funds. Skip and advance; a reinstated owner fires next time.
      const [owner] = await db
        .select({
          approval_status: usersTable.approval_status,
          is_suspended: usersTable.is_suspended,
          trust_score: usersTable.trust_score,
          deletion_status: usersTable.deletion_status,
        })
        .from(usersTable)
        .where(eq(usersTable.id, sub.user_id))
        .limit(1);
      if (!recurringOwnerMayFire(owner)) {
        const nextFire = computeNextFireAt(sub.recurrence, sub.day_of_week, sub.time_of_day, now);
        await db.update(recurringRequestsTable).set({ next_fire_at: nextFire })
          .where(eq(recurringRequestsTable.id, sub.id));
        logger.info({ recurringId: sub.id }, "recurring-worker: owner not eligible to fire, occurrence skipped");
        continue;
      }
      if (isHeldRequestModeration(sub) || sub.moderation_status !== "approved") {
        const nextFire = computeNextFireAt(sub.recurrence, sub.day_of_week, sub.time_of_day, now);
        await db.update(recurringRequestsTable).set({ next_fire_at: nextFire })
          .where(eq(recurringRequestsTable.id, sub.id));
        logger.info({ recurringId: sub.id }, "recurring-worker: held content skipped pending moderation");
        continue;
      }
      // Legacy paid subscriptions created before amounts were required:
      // an immediate/PIF occurrence with no amount cannot be charged or
      // reserve-checked, so firing it would dispatch helpers on an empty
      // payment promise. Skip, advance, and tell the requester to recreate
      // it with an amount (payment type/amount aren't editable via PATCH).
      if (sub.payment_type !== "goodwill" && !((sub.pay_it_forward_amount ?? 0) > 0)) {
        const nextFire = computeNextFireAt(sub.recurrence, sub.day_of_week, sub.time_of_day, now);
        await db.update(recurringRequestsTable).set({
          next_fire_at: nextFire,
        }).where(eq(recurringRequestsTable.id, sub.id));
        // Owner-directed notices use the always-on task_accepted class:
        // nearby_requests is the helper-discovery opt-in, so a requester
        // who turned that off (or paused optional alerts) would never
        // learn their own recurring request didn't post / needs payment.
        await sendPushToUser(sub.user_id, {
          title: "Recurring request not posted — amount needed",
          body:
            `"${sub.title}" wasn't posted: it is set to ` +
            `${sub.payment_type === "immediate" ? "Immediate Payment" : "Pay It Forward"} ` +
            "but has no amount. Delete it and recreate it with an amount, or choose Goodwill. " +
            "The next scheduled occurrence will check again.",
          urgency: "normal",
          notifType: "task_accepted" as const,
        }).catch(() => {
          logger.warn(
            { recurringId: sub.id },
            "recurring-worker: amount-needed notice push failed",
          );
        });
        logger.warn(
          { recurringId: sub.id, paymentType: sub.payment_type, nextFire },
          "recurring-worker: skipped paid occurrence with no amount",
        );
        continue;
      }
      // PIF funded reserve before dispatch (approved hybrid model), same
      // gate as POST /requests, checked at fire time and under the same lock
      // as the insert. An unfunded occurrence is skipped, the schedule
      // advances (the next occurrence re-checks), and the requester is told.
      // A disabled pool keeps the requester-repays-helper-later path.
      const needsPifReserve =
        sub.payment_type === "pay_it_forward" &&
        (sub.pay_it_forward_amount ?? 0) > 0 &&
        (await isPoolEnabled());

      // ── PIF waterfall parity at fire time (fundraising package gap,
      // 2026-12-31) ─────────────────────────────────────────────────────
      // POST /requests enforces the per-request cap, one outstanding
      // front, the weekly pool-draw cap, and health-band throttling at
      // creation. A recurring PIF subscription was only cap-checked at
      // subscription creation, so its fires bypassed the other three
      // gates entirely — and a legacy subscription above the cap (or a
      // cap lowered since) bypassed all four. Fire time now enforces
      // the same gates with the same helpers: a gated occurrence is
      // skipped, the schedule advances (the next occurrence re-checks),
      // and the requester is told why. Recurring occurrences carry no
      // emergency urgency, so no emergency exemption applies here.
      // $0 PIF / Pay Now / Goodwill occurrences carry no front and are
      // never gated.
      const pifFront = sub.pay_it_forward_amount ?? 0;
      if (sub.payment_type === "pay_it_forward" && pifFront > 0) {
        const skipPifGate = async (
          gate: string,
          title: string,
          body: string,
          fields: Record<string, unknown>,
        ): Promise<void> => {
          const nextFire = computeNextFireAt(sub.recurrence, sub.day_of_week, sub.time_of_day, now);
          await db.update(recurringRequestsTable).set({ next_fire_at: nextFire })
            .where(eq(recurringRequestsTable.id, sub.id));
          await sendPushToUser(sub.user_id, {
            title,
            body,
            urgency: "normal",
            notifType: "task_accepted" as const,
          }).catch(() => {
            logger.warn({ recurringId: sub.id, gate }, "recurring-worker: PIF gate notice push failed");
          });
          logger.warn(
            { recurringId: sub.id, gate, ...fields, nextFire },
            "recurring-worker: skipped pay-it-forward occurrence at a waterfall gate",
          );
        };

        // Per-request front cap — legacy subscriptions created before
        // the cap (or above a future lower cap) must not fire over it.
        if (pifFront > PIF_FRONT_CAP) {
          await skipPifGate(
            "pif_front_cap_exceeded",
            "Recurring request not posted — Pay It Forward cap",
            `"${sub.title}" wasn't posted: Pay It Forward fronts are capped at $${PIF_FRONT_CAP} per request, ` +
              `and this subscription is set to $${pifFront.toFixed(2)}. Delete it and recreate it at or below the cap, ` +
              "or choose Immediate Payment or Goodwill. The next scheduled occurrence will check again.",
            { front: pifFront, cap: PIF_FRONT_CAP },
          );
          continue;
        }

        // One outstanding front per requester (same rows POST /requests
        // judges: in-flight fronts, or completed with an unpaid pledge).
        const outstandingRows = await db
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
              eq(requestsTable.requester_id, sub.user_id),
              eq(requestsTable.payment_type, "pay_it_forward"),
              or(
                inArray(requestsTable.status, [...PIF_IN_FLIGHT_STATUSES]),
                eq(requestsTable.status, "completed"),
              ),
            )
          );
        const outstandingFront = findOutstandingPifFront(outstandingRows);
        if (outstandingFront) {
          await skipPifGate(
            "pif_outstanding_front",
            "Recurring request not posted — Pay It Forward front outstanding",
            `"${sub.title}" wasn't posted: the Community Pool fronts one Pay It Forward request at a time per neighbor, ` +
              "and an earlier front is still outstanding. Once it is repaid or resolved this subscription will fire again. " +
              "The next scheduled occurrence will check again.",
            { outstandingRequestId: outstandingFront.id },
          );
          continue;
        }

        // Weekly pool-draw cap ($90 per rolling 7 days, same window and
        // counting rules as POST /requests; cancelled never counts).
        const weeklyWindowStart = new Date(now.getTime() - PIF_WEEKLY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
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
              eq(requestsTable.requester_id, sub.user_id),
              eq(requestsTable.payment_type, "pay_it_forward"),
              sql`${requestsTable.created_at} >= ${weeklyWindowStart}`,
            )
          );
        const weeklyVerdict = evaluatePifWeeklyCap({
          front: pifFront,
          frontedInWindow: sumPifFrontsInWindow(weeklyRows, now),
        });
        if (!weeklyVerdict.allowed) {
          await skipPifGate(
            "pif_weekly_cap_exceeded",
            "Recurring request not posted — weekly Pay It Forward limit",
            `"${sub.title}" wasn't posted: the Community Pool has fronted $${weeklyVerdict.fronted_in_window.toFixed(2)} ` +
              `for your Pay It Forward requests in the last ${PIF_WEEKLY_WINDOW_DAYS} days, and the weekly limit is ` +
              `$${weeklyVerdict.weekly_cap.toFixed(2)} per neighbor. The next scheduled occurrence will check again.`,
            { frontedInWindow: weeklyVerdict.fronted_in_window, weeklyCap: weeklyVerdict.weekly_cap },
          );
          continue;
        }

        // Health-band throttle — same conditions and fail-open posture
        // as POST /requests: only when the funded-reserve gate applies,
        // and a health-lookup failure never skips an occurrence on its
        // own (the reserve gate under its lock remains the hard check).
        if (needsPifReserve) {
          try {
            const [throttleBalance, reservePolicy, hourlyRate] = await Promise.all([
              getPoolBalance(),
              getPoolReservePolicy(),
              getHourlyMinimumRate(),
            ]);
            const throttle = evaluatePifFrontThrottle({
              front: pifFront,
              balance: throttleBalance,
              requiredReserve: pifRequiredReserveDollars({
                helpersCovered: reservePolicy.helpersCovered,
                guaranteedHours: reservePolicy.guaranteedHours,
                safetyMultiplier: reservePolicy.safetyMultiplier,
                hourlyRate,
              }),
            });
            if (!throttle.allowed) {
              await skipPifGate(
                "pif_pool_health_throttle",
                "Recurring request not posted — Community Pool health",
                throttle.band === "critical"
                  ? `"${sub.title}" wasn't posted: the Community Pool's health is critical right now, so new Pay It Forward fronts are paused until the pool recovers. The next scheduled occurrence will check again.`
                  : `"${sub.title}" wasn't posted: the Community Pool's health is low right now, so new Pay It Forward fronts are capped at $${throttle.cap.toFixed(2)} until the pool recovers. The next scheduled occurrence will check again.`,
                { band: throttle.band, poolHealthPct: throttle.pool_health_pct, cap: throttle.cap },
              );
              continue;
            }
          } catch (err) {
            logger.warn({ err, recurringId: sub.id }, "recurring-worker: PIF health-band throttle lookup failed — continuing to the funded-reserve gate");
          }
        }
      }

      // Same moderation screen as POST /requests: severe matches are held
      // from helpers until admin review; soft flags go live flagged.
       const occurrenceMod = moderateRequestText(sub.title, sub.description ?? "");
       if (occurrenceMod.blocked) {
         await recordContentModerationEvent({
           contentType: "recurring_request",
           contentId: sub.id,
           actorUserId: sub.user_id,
           decision: "blocked",
           reason: occurrenceMod.reason,
         });
         await db.update(recurringRequestsTable)
           .set({ moderation_status: "held", moderation_reason: "blocked_content_requires_admin_review" })
           .where(eq(recurringRequestsTable.id, sub.id));
         logger.warn({ recurringId: sub.id }, "recurring-worker: unsafe content paused pending review");
         continue;
       }
       const occurrenceStorage = moderationStorage(occurrenceMod);
      // Floor lock (migration 0211): lock this occurrence's compensation
      // floor at fire/posting time, same as POST /requests. Recurring
      // occurrences carry no hours estimate, so the floor is the
      // category-scaled flat minimum in force today.
      const lockedCompensationFloor = await getGuaranteedMinimum(null, sub.category);
      const insertOccurrence = (executor: Pick<typeof db, "insert">) => executor.insert(requestsTable).values({
         compensation_floor_amount: lockedCompensationFloor,
         moderation_status: occurrenceStorage.moderation_status,
         moderation_reason: occurrenceStorage.moderation_reason,
        title: sub.title,
        description: sub.description ?? undefined,
        category: sub.category as "groceries" | "transportation" | "errands" | "home_repair" | "medical" | "emergency" | "other" | "stock_shelves" | "event_setup" | "delivery_run" | "tech_support" | "local_farm" | "food_pantry" | "moving_labor" | "pet_care" | "childcare" | "senior_care" | "yard_work" | "tutoring" | "cleaning" | "meal_prep" | "paperwork" | "business_services" | "legal_aid" | "financial_coaching" | "job_assistance" | "language_help" | "mental_health_peer" | "technology_help",
        urgency: "medium",
        // Pay Now hold (approved hybrid model), mirroring POST /requests:
        // an immediate-pay occurrence stays pending_payment — not pushed to
        // helpers, listed, or claimable — until the requester completes
        // checkout from the request page and the Stripe webhook flips it to
        // open. Abandoned checkouts expire after 72h (cleanup worker).
        status:
          sub.payment_type === "immediate" && (sub.pay_it_forward_amount ?? 0) > 0
            ? "pending_payment"
            : "open",
        payment_type: sub.payment_type as "immediate" | "pay_it_forward" | "goodwill",
        requester_id: sub.user_id,
        lat: sub.lat,
        lng: sub.lng,
        neighborhood: sub.neighborhood ?? undefined,
        pay_it_forward_amount: sub.pay_it_forward_amount ?? undefined,
        // PIF split-brain guard (same as POST /requests): a recurring PIF
        // occurrence must carry its repayment pledge too, or the pledge
        // lifecycle never engages for money the pool fronted at completion.
        pledge_amount: resolvePifAmounts(sub.payment_type as "immediate" | "pay_it_forward" | "goodwill", sub.pay_it_forward_amount, null).pledge_amount ?? undefined,
      }).returning();

      const inserted = !needsPifReserve
        ? { rows: await insertOccurrence(db) }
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
            pledge: sub.pay_it_forward_amount!,
            unrestrictedBalance: await getUnrestrictedPoolBalance(),
            outstandingPledges: outstanding?.total ?? 0,
            outstandingAllowances: outstanding?.allowance ?? 0,
          });
            return reserve.funded ? { rows: await insertOccurrence(tx) } : { rows: null, available: reserve.available };
          });
      if (!inserted.rows) {
        const nextFire = computeNextFireAt(sub.recurrence, sub.day_of_week, sub.time_of_day, now);
        await db.update(recurringRequestsTable).set({
          next_fire_at: nextFire,
        }).where(eq(recurringRequestsTable.id, sub.id));
        await sendPushToUser(sub.user_id, {
          title: "Recurring request not posted — pool funding",
          body:
            `"${sub.title}" wasn't posted: the Community Pool can currently fund up to ` +
            `$${inserted.available!.toFixed(2)} for pay-it-forward, below this request's ` +
            `$${sub.pay_it_forward_amount!.toFixed(2)}. Lower the amount, or post it as ` +
            "Pay Now or Goodwill. The next scheduled occurrence will check again.",
          urgency: "normal",
          notifType: "task_accepted" as const,
        }).catch(() => {
          logger.warn(
            { recurringId: sub.id },
            "recurring-worker: unfunded-PIF notice push failed",
          );
        });
        logger.warn(
          { recurringId: sub.id, pledge: sub.pay_it_forward_amount, available: inserted.available!, nextFire },
          "recurring-worker: skipped unfunded pay-it-forward occurrence",
        );
        continue;
      }
      const [newReq] = inserted.rows;
       await recordContentModerationEvent({
         contentType: "request",
         contentId: newReq.id,
         actorUserId: sub.user_id,
         decision: occurrenceMod.decision,
         reason: occurrenceStorage.moderation_reason,
       });

      const nextFire = computeNextFireAt(sub.recurrence, sub.day_of_week, sub.time_of_day, now);
      await db.update(recurringRequestsTable).set({
        last_fired_at: now,
        next_fire_at: nextFire,
      }).where(eq(recurringRequestsTable.id, sub.id));

      const [user] = await db.select({ name: usersTable.name }).from(usersTable)
        .where(eq(usersTable.id, sub.user_id)).limit(1);
      const userName = user?.name ?? "A neighbor";

      if (newReq && isHeldRequestModeration(newReq)) {
        await sendPushToUser(sub.user_id, {
          title: "Recurring request under review",
          body: `"${sub.title}" needs a quick safety review before it goes to nearby helpers.`,
          urgency: "normal",
          requestId: newReq.id,
          notifType: "task_accepted" as const,
        }).catch(() => {
          logger.warn({ recurringId: sub.id }, "recurring-worker: review notice push failed");
        });
      } else if (newReq?.status === "pending_payment") {
        await sendPushToUser(sub.user_id, {
          title: "Complete payment to post your recurring request",
          body:
            `"${sub.title}" is ready: complete the $${sub.pay_it_forward_amount!.toFixed(2)} ` +
            "payment from the request page and it will go live to nearby helpers.",
          urgency: "normal",
          requestId: newReq?.id,
          notifType: "task_accepted" as const,
        }).catch(() => {
          logger.warn(
            { recurringId: sub.id },
            "recurring-worker: payment-needed push failed",
          );
        });
      } else await sendPushToNearbyHelpers(sub.lat, sub.lng, 10, {
        title: `📅 Recurring Help Needed`,
        body: `${userName} needs help with "${sub.title}". It's a ${sub.recurrence} request — tap to claim.`,
        urgency: "normal",
        requestId: newReq?.id,
        notifType: "nearby_requests" as const,
      }).catch(() => {
        logger.warn(
          { recurringId: sub.id },
          "recurring-worker: push delivery failed; subscription remains scheduled",
        );
      });

      logger.info({ recurringId: sub.id, newRequestId: newReq?.id }, "recurring-worker: fired");
    } catch (err) {
      logger.error({ err, recurringId: sub.id }, "recurring-worker: failed to fire subscription");
    }
  }
}

// Recurring day label for display
export function dayLabel(dow: number | null | undefined): string {
  if (dow == null) return "";
  return DAYS[dow] ?? "";
}

