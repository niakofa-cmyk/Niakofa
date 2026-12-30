import { isFeatureEnabled } from "../lib/launch-flags";
import { Router } from "express";
import { db, usersTable, requestsTable, userSettingsTable } from "@workspace/db";
import { eq, sql, and, gte, inArray } from "drizzle-orm";
import { getConnectedUserIds, sendToUser } from "../lib/ws-hub";
import { cacheGet, cacheSet, cacheDel } from "../lib/cache";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { adminLimiter } from "../middlewares/rate-limit";
import { logger } from "../lib/logger";
import { getTrustTier } from "@workspace/trust-tiers";
import { blockedUserIdsAgainst, blockedUserIdsPerCounterpart } from "../lib/user-blocks";

const LEADERBOARD_CACHE_KEY = "leaderboard:all";
const LEADERBOARD_TTL = 60; // 60 seconds

const router = Router();

// Target-side standing for ranking: a helper who was denied, suspended,
// banned (trust_score <= -1), or is pending deletion must not keep a public
// rank with name/avatar/city — mirrors requireApproved / isApprovedWsActor.
// REWARDS is launch-gated today, but the admin audit read and any future
// re-enable must rank only helpers in good standing.
const rankableHelper = and(
  eq(usersTable.is_helper, true),
  eq(usersTable.approval_status, "approved"),
  eq(usersTable.is_suspended, false),
  eq(usersTable.deletion_status, "active"),
  sql`(${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1)`
);

// ── Tier helper — re-exports the canonical @workspace/trust-tiers logic.
// Previously this was a hand-copied "mirror" of TrustTierBadge.tsx that had
// drifted from the real shared thresholds (missing the anti-gaming
// trustScore >= 50 guard on the "verified" tier). Now there is exactly one
// implementation, imported here, not re-derived. ────────────────────────────
export const getTierName = getTrustTier;

// ── Monthly contributions per helper ─────────────────────────────────────────
async function fetchMonthlyContributions(): Promise<Map<number, number>> {
  const firstOfMonth = new Date();
  firstOfMonth.setDate(1);
  firstOfMonth.setHours(0, 0, 0, 0);

  try {
    const rows = await db
      .select({
        helper_id: requestsTable.helper_id,
        count: sql<number>`COUNT(*)::int`,
      })
      .from(requestsTable)
      .where(
        and(
          eq(requestsTable.status, "completed"),
          gte(requestsTable.completed_at, firstOfMonth)
        )
      )
      .groupBy(requestsTable.helper_id);

    const map = new Map<number, number>();
    for (const row of rows) {
      if (row.helper_id != null) map.set(row.helper_id, row.count);
    }
    return map;
  } catch {
    return new Map();
  }
}

// ── Leaderboard query ─────────────────────────────────────────────────────────
async function fetchLeaderboard(city?: string) {
  const [helpers, monthlyMap] = await Promise.all([
    db
      .select()
      .from(usersTable)
      .where(rankableHelper)
      .orderBy(sql`${usersTable.help_count} * 10 + COALESCE(${usersTable.trust_score}, 0) DESC`)
      .limit(50),
    fetchMonthlyContributions(),
  ]);

  // City/neighborhood filter (case-insensitive)
  const filtered = city
    ? helpers.filter(
        (u) =>
          u.neighborhood?.toLowerCase().includes(city.toLowerCase()) ||
          u.city?.toLowerCase().includes(city.toLowerCase())
      )
    : helpers;

  // Enforce the "Anonymous giving" privacy toggle: it saved to user_settings
  // but nothing read it, so contributions still appeared under the helper's
  // real name/avatar/neighborhood. Anonymous entries keep rank + stats but
  // carry no identifying fields (the client also disables profile click-
  // through for them via the anonymous flag).
  const top = filtered.slice(0, 25);
  const anonymousIds = new Set<number>();
  if (top.length > 0) {
    const settingsRows = await db
      .select({ user_id: userSettingsTable.user_id })
      .from(userSettingsTable)
      .where(
        and(
          inArray(userSettingsTable.user_id, top.map((u) => u.id)),
          eq(userSettingsTable.privacy_anonymous_giving, true)
        )
      );
    for (const row of settingsRows) anonymousIds.add(row.user_id);
  }

  const entries = top.map((u, i) => {
    const anonymous = anonymousIds.has(u.id);
    return {
    // A real id would resolve to a name via /users/:id/public.
    id: anonymous ? -(i + 1) : u.id,
    name: anonymous ? "Anonymous" : u.name,
    anonymous,
    neighborhood: anonymous ? null : u.neighborhood ?? null,
    city: anonymous ? null : u.city ?? null,
    help_count: u.help_count ?? 0,
    trust_score: u.trust_score ?? 0,
    avatar_url: anonymous ? null : u.avatar_url ?? null,
    tier: getTierName(u.trust_score ?? 0, u.help_count ?? 0),
    rank: i + 1,
    monthly_contributions: monthlyMap.get(u.id) ?? 0,
    };
  });

  // Determine city-level rankings (neighborhood #1 badge)
  // Group by neighborhood and find top helper per neighborhood
  const neighborhoodRank = new Map<string, number>(); // neighborhood → top helper id
  const seenNeighborhoods = new Set<string>();
  for (const entry of entries) {
    const hood = entry.neighborhood ?? entry.city ?? "";
    if (hood && !seenNeighborhoods.has(hood)) {
      seenNeighborhoods.add(hood);
      neighborhoodRank.set(hood, entry.id);
    }
  }

  return entries.map((entry) => {
    const hood = entry.neighborhood ?? entry.city ?? "";
    const isNeighborhoodTop = hood
      ? neighborhoodRank.get(hood) === entry.id
      : false;
    return { ...entry, is_neighborhood_top: isNeighborhoodTop };
  });
}

// ── Invalidate cache whenever the leaderboard changes ─────────────────────────
export async function invalidateLeaderboardCache(): Promise<void> {
  await cacheDel(LEADERBOARD_CACHE_KEY);
}

type LeaderboardEntry = Awaited<ReturnType<typeof fetchLeaderboard>>[number];

/**
 * Re-sequence ranks after per-viewer blocked-pair filtering. Entries
 * arrive with their pre-filter rank (and anonymous placeholder ids
 * derived from it), so a viewer who cannot see rank 2 would see ranks
 * 1, 3, 4 — the gap itself hints a hidden entry's position. Visible
 * entries are renumbered from 1 in order, anonymous placeholders are
 * re-derived from the new rank, and the neighborhood-top badge is
 * recomputed over visible entries so the next visible helper in a
 * neighborhood is promoted instead of the badge vanishing.
 */
export function resequenceLeaderboardEntries(
  entries: LeaderboardEntry[],
): LeaderboardEntry[] {
  const seenNeighborhoods = new Set<string>();
  return entries.map((entry, i) => {
    const hood = entry.neighborhood ?? entry.city ?? "";
    const isNeighborhoodTop = hood ? !seenNeighborhoods.has(hood) : false;
    if (hood) seenNeighborhoods.add(hood);
    return {
      ...entry,
      id: entry.anonymous ? -(i + 1) : entry.id,
      rank: i + 1,
      is_neighborhood_top: isNeighborhoodTop,
    };
  });
}

/**
 * Deliver a leaderboard_update per recipient with that recipient's blocked
 * entries removed — the realtime mirror of the GET /leaderboard filter.
 * broadcastToAuthenticated sent one shared frame to every socket, so a
 * blocked counterpart's name/avatar/city/id and tier-change banner still
 * arrived live even though HTTP hides them. Anonymous placeholder entries
 * (negative ids, no identity) and the recipient's own entry stay. The
 * block lookup fails closed: on error the update is withheld entirely
 * rather than broadcast unfiltered. sendToUser still applies the
 * approved-only standing filter for leaderboard_update.
 */
async function deliverLeaderboardUpdate(
  entries: LeaderboardEntry[],
  extraForRecipient: (blockedIds: Set<number>) => Record<string, unknown>,
): Promise<void> {
  const recipientIds = getConnectedUserIds();
  if (recipientIds.length === 0) return;
  const entryIds = entries.map((entry) => entry.id).filter((id) => id > 0);
  let blockedByRecipient: Map<number, Set<number>>;
  try {
    blockedByRecipient = await blockedUserIdsPerCounterpart(entryIds, recipientIds);
  } catch (err) {
    logger.error({ err }, "leaderboard: blocked-pair lookup failed — realtime update withheld");
    return;
  }
  await Promise.all(recipientIds.map((recipientId) => {
    const blockedIds = blockedByRecipient.get(recipientId) ?? new Set<number>();
    return sendToUser(recipientId, {
      type: "leaderboard_update",
      payload: {
        entries: resequenceLeaderboardEntries(
          entries.filter((entry) => !blockedIds.has(entry.id)),
        ),
        ...extraForRecipient(blockedIds),
      },
    });
  }));
}

// ── Broadcast helper (called by requests.ts after completion) ─────────────────
export async function broadcastLeaderboardUpdate(
  changedUserId: number,
  prevHelpCount: number,
  prevTrustScore: number
): Promise<void> {
  if (!isFeatureEnabled("REWARDS")) return;
  const [[updatedUser], entries, [changedSettings]] = await Promise.all([
    db.select().from(usersTable).where(eq(usersTable.id, changedUserId)).limit(1),
    fetchLeaderboard(),
    db
      .select({ privacy_anonymous_giving: userSettingsTable.privacy_anonymous_giving })
      .from(userSettingsTable)
      .where(eq(userSettingsTable.user_id, changedUserId))
      .limit(1),
  ]);

  const hideIdentity = !!changedSettings?.privacy_anonymous_giving;
  const publicChangedId = hideIdentity ? 0 : changedUserId;

  const newTier = updatedUser
    ? getTierName(updatedUser.trust_score ?? 0, updatedUser.help_count ?? 0)
    : null;
  const oldTier = getTierName(prevTrustScore, prevHelpCount);

  // Send only to authenticated sockets — leaderboard data contains real user
  // names and cities that should not be visible to unauthenticated WS clients.
  // Per-recipient delivery: a recipient in a blocked pair with the changed
  // user gets neither their entry nor their tier-change name/id.
  const tierChange =
    newTier && newTier !== oldTier && updatedUser
      ? {
          user_id: publicChangedId,
          // Respect anonymous giving in the tier-up banner too.
          name: hideIdentity
            ? "Anonymous"
            : updatedUser.name,
          from_tier: oldTier,
          to_tier: newTier,
        }
      : null;
  await deliverLeaderboardUpdate(entries, (blockedIds) => ({
    changed_user_id: blockedIds.has(changedUserId) ? 0 : publicChangedId,
    tier_change: blockedIds.has(changedUserId) ? null : tierChange,
  }));
}

// ── GET /leaderboard — initial HTTP fetch (cached 60s) ────────────────────────
// requireAuth gates this because the leaderboard exposes real user names and
// cities — it should only be visible to authenticated members of the platform,
// not scraped by unauthenticated bots or competitor tools.
router.get("/leaderboard", requireAuth, async (req, res) => {
  const city = req.query.city as string | undefined;
  const cacheKey = city ? `leaderboard:city:${city.toLowerCase()}` : LEADERBOARD_CACHE_KEY;

  const cached = await cacheGet(cacheKey);
  const entries = (cached ?? await fetchLeaderboard(city)) as Awaited<ReturnType<typeof fetchLeaderboard>>;
  if (!cached) await cacheSet(cacheKey, entries, LEADERBOARD_TTL);

  // The cached ranking is shared, but blocks are per-viewer: a blocked
  // pair must not resolve each other's name/avatar/city/id here when
  // /users/:id/public already hides them. Anonymous entries carry a
  // negative placeholder id and no identity, so they stay; the caller's
  // own entry stays. Lookup failure fails closed.
  const callerId = req.authenticatedUserId!;
  const blockedIds = await blockedUserIdsAgainst(
    entries.map((entry) => entry.id).filter((id) => id > 0 && id !== callerId),
    [callerId],
  );
  return res.json(
    resequenceLeaderboardEntries(
      entries.filter((entry) => !blockedIds.has(entry.id)),
    ),
  );
});

// ── GET /leaderboard/cities — list of distinct cities/neighborhoods ────────────
router.get("/leaderboard/cities", requireAuth, async (_req, res) => {
  const helpers = await db
    .select({ neighborhood: usersTable.neighborhood, city: usersTable.city })
    .from(usersTable)
    .where(rankableHelper);

  const cities = new Set<string>();
  for (const h of helpers) {
    if (h.neighborhood) cities.add(h.neighborhood);
    if (h.city) cities.add(h.city);
  }

  return res.json(Array.from(cities).sort());
});

// ── POST /leaderboard/recalculate — force leaderboard recalculation ────────────
// Admin only. Invalidates cache and recalculates all rankings.
router.post("/leaderboard/recalculate", requireAuth, requireAdmin(), adminLimiter, async (_req, res) => {
  try {
    await invalidateLeaderboardCache();
    
    // Recalculate completed-help totals only. Gratitude history is private and
    // no longer drives public goodwill rankings or score restoration.
    const helpers = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.is_helper, true));
    
    let recalculated = 0;
    for (const helper of helpers) {
      // Recalculate help_count from actual completed requests
      const completedCount = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(requestsTable)
        .where(
          and(
            eq(requestsTable.helper_id, helper.id),
            eq(requestsTable.status, "completed")
          )
        );
      
      const actualHelpCount = completedCount[0]?.count ?? 0;
      
      // Update if different
      if (actualHelpCount !== helper.help_count) {
        await db
          .update(usersTable)
          .set({ help_count: actualHelpCount })
          .where(eq(usersTable.id, helper.id));
        recalculated++;
      }
    }
    
    // Fetch fresh leaderboard after recalculation
    const entries = await fetchLeaderboard();
    
    await deliverLeaderboardUpdate(entries, () => ({
      recalculated,
      message: `Leaderboard recalculated: ${recalculated} helpers updated`,
    }));
    
    return res.json({
      ok: true,
      recalculated,
      message: `Leaderboard recalculated: ${recalculated} helpers updated`,
    });
  } catch (err) {
    logger.error({ err }, "leaderboard: recalculation failed");
    return res.status(500).json({ error: "Failed to recalculate leaderboard" });
  }
});

export default router;
