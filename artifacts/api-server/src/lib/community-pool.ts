import { isFeatureEnabled } from "./launch-flags";
import {
  db,
  communityPoolLedgerTable,
  communityPoolFinancialEventsTable,
  poolPendingMinimumsTable,
  systemSettingsTable,
  usersTable,
  transactionsTable,
  communitiesTable,
  diasporaHubsTable,
  requestsTable,
  requestCancellationSettlementsTable,
} from "@workspace/db";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { logger } from "./logger";
import { logHandledFailure } from "./handled-failure";
import { broadcast } from "./ws-hub";
import { isActiveApprovedAdmin } from "./admin-standing";
import { getEffectiveTier, getTierWageMultiplier } from "@workspace/trust-tiers";
import { tierHistoryWithoutLeaderBonus } from "./leader-tier";
import { isPoolSettlementAccountingInvariant } from "./pool-financial-integrity";
import { groupPendingMinimumsByScope } from "./pool-pending-queue";
import { canonicalCountyState, findOrCreateCommunityForJurisdiction } from "./community-scope";

/**
 * Community Pool service.
 *
 * The pool fronts helper payments immediately when a pay-it-forward request
 * completes and pays a guaranteed minimum per completed task. All debits are
 * serialized with a transaction-scoped advisory lock so two simultaneous
 * completions can never overdraw the pool.
 */

// Advisory lock key for pool debits. Distinct from the migration lock (727501).
const POOL_LOCK_KEY = 727502;

/** Round a dollar amount to whole cents to avoid float drift in pool math. */
export function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

/** Round a dollar amount to a cents-exact dollar value. */
export function roundMoney(dollars: number): number {
  return toCents(dollars) / 100;
}

export async function isPoolEnabled(): Promise<boolean> {
  try {
    const [row] = await db
      .select({ value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, "pool_enabled"))
      .limit(1);
    // Default ON when the setting row is missing
    return row ? row.value === "true" : true;
  } catch (err) {
    // Log so DB connectivity issues are visible in monitoring rather than
    // silently returning a default that may mask infrastructure failures.
    logger.error({ err }, "community-pool: isPoolEnabled DB error — defaulting to disabled");
    return false;
  }
}

/**
 * Per-hour minimum wage used to scale the guaranteed minimum by estimated task
 * duration.
 *
 * Resolution order (per-county livable wage override):
 *   1. communities.hourly_rate for the given communityId (county-level override)
 *   2. system_settings pool_minimum_hourly_rate (global platform default)
 *   3. Hard-coded $15/hr (DB unavailable fallback)
 *
 * This lets sponsoring counties set their own livable wage floor at onboarding
 * via POST /admin/communities/:id (sets communities.hourly_rate) rather than
 * being locked to the single global $15/hr default.
 */
export async function getHourlyMinimumRate(communityId?: number | null): Promise<number> {
  try {
    // 1. Check for a community-level override when a communityId is provided.
    if (communityId != null) {
      const [community] = await db
        .select({ hourly_rate: communitiesTable.hourly_rate })
        .from(communitiesTable)
        .where(eq(communitiesTable.id, communityId))
        .limit(1);
      if (community?.hourly_rate != null && community.hourly_rate > 0) {
        return community.hourly_rate;
      }
    }

    // 2. Fall back to the global system setting.
    const [row] = await db
      .select({ value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, "pool_minimum_hourly_rate"))
      .limit(1);
    const parsed = row ? parseFloat(row.value) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 15;
  } catch (err) {
    // Log so DB connectivity issues are visible in monitoring rather than
    // silently returning a default that may mask infrastructure failures.
    logger.error({ err }, "community-pool: getHourlyMinimumRate DB error — defaulting to $15/hr");
    return 15;
  }
}

/**
 * Returns the community_id new users should be assigned to at registration.
 *
 * Prior to this function, `users.community_id` was never written anywhere in
 * the codebase — every user resolved to the NULL/global bucket regardless of
 * getGuaranteedMinimum()'s per-community pool-health-ratio logic below, which
 * was fully implemented but silently inert. This closes that gap.
 *
 * Resolution order:
 *   1. system_settings.default_community_id, if set and it references a real
 *      community row (lets an admin designate a primary county explicitly).
 *   2. The lowest-id community row — the seeded primary community on a
 *      fresh install.
 *   3. null — no communities exist yet; callers must fail closed for
 *      community-scoped money movement until one is configured.
 */
export async function getDefaultCommunityId(): Promise<number | null> {
  try {
    const [settingRow] = await db
      .select({ value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, "default_community_id"))
      .limit(1);
    const configured = settingRow ? parseInt(settingRow.value, 10) : NaN;
    if (Number.isFinite(configured)) {
      const [exists] = await db
        .select({ id: communitiesTable.id })
        .from(communitiesTable)
        .where(eq(communitiesTable.id, configured))
        .limit(1);
      if (exists) return exists.id;
      logger.warn(
        { configured },
        "community-pool: default_community_id setting points to a missing community — falling back",
      );
    }

    const [first] = await db
      .select({ id: communitiesTable.id })
      .from(communitiesTable)
      .orderBy(asc(communitiesTable.id))
      .limit(1);
    return first?.id ?? null;
  } catch (err) {
    logger.error({ err }, "community-pool: getDefaultCommunityId DB error — new user will fall back to global pool");
    return null;
  }
}

/** True only for a finite latitude in [-90, 90] and longitude in [-180, 180]. */
export function isValidCoordinatePair(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export interface CommunityCreationStanding {
  approval_status?: string | null;
  is_suspended?: boolean | null;
  deletion_status?: string | null;
}

/**
 * Only an approved account in good standing may cause a fresh location to
 * auto-create a Community Pool row. Every account starts "pending", so
 * without this gate a never-approved (or suspended/deleting) account could
 * teleport county to county and mint unapproved pool rows — each with a
 * default $10,000 target reserve — before any admin review. Pending
 * accounts still resolve to an EXISTING community; creation waits until
 * approval, after which the next location ping creates/resolves as usual.
 */
export function canAutoCreateCommunityFromLocation(
  user: CommunityCreationStanding | null | undefined,
): boolean {
  return (
    user?.approval_status === "approved" &&
    user.is_suspended === false &&
    user.deletion_status === "active"
  );
}

/**
 * Resolve a community from stored coordinates without changing any data.
 * Claim-time callers persist the result only after a successful match, which
 * keeps this lookup safe to run speculatively.
 */
export async function resolveCommunityIdForCoords(
  lat: number,
  lng: number,
  options: { createIfMissing?: boolean } = {},
): Promise<number | null> {
  // Out-of-range or non-finite coordinates are not a place: never geocode
  // them and never let them create a community.
  if (!isValidCoordinatePair(lat, lng)) return null;
  // Keep this route dependency lazy: community-pool is imported by many
  // isolated API modules and should not eagerly load the whole civic router.
  const { reverseGeocode } = await import("../routes/civic");
  // Preserve the distinction between a valid no-match and provider
  // unavailability. Callers that mutate a user's assignment must not turn a
  // transient Mapbox outage into a destructive NULL/global assignment.
  const place = await reverseGeocode(lat, lng);
  if (!place) return null;
  const jurisdiction = canonicalCountyState(place);
  if (!jurisdiction) return null;

  const result = await db.execute<{ id: number }>(sql`
    SELECT id
    FROM communities
    WHERE LOWER(TRIM(REGEXP_REPLACE(county, '\\s+County$', '', 'i'))) = LOWER(TRIM(${jurisdiction.county}))
      AND UPPER(TRIM(state)) = UPPER(TRIM(${jurisdiction.state}))
    ORDER BY id ASC
    LIMIT 1
  `);
  if (result.rows[0]?.id) return result.rows[0].id;
  if (!options.createIfMissing) return null;

  const created = await findOrCreateCommunityForJurisdiction(jurisdiction);
  return created.communityId;
}

export type ClaimScopeDecision =
  | { ok: true; resolvedCommunityId?: number }
  | { ok: false; reason: "community_unresolved" };

/**
 * Shared "does this community_id actually mean anything" check.
 *
 * A user whose community_id is NULL, or whose community_id is merely the
 * untouched system default, has never had their real location resolved.
 * Both claim-time scoping and the location-driven resolvers below need this
 * exact definition of "unresolved" so a Fort Worth default doesn't quietly
 * masquerade as a Kansas City user's real community.
 */
export function isUnresolvedCommunityAssignment(
  communityId: number | null,
  defaultCommunityId: number | null,
): boolean {
  return (
    communityId == null ||
    (defaultCommunityId != null && communityId === defaultCommunityId)
  );
}

/**
 * Decide whether a helper claiming a request has a resolvable Community
 * Pool scope, and auto-resolve it from their own coordinates when possible.
 *
 * Pulled out of the /requests/:id/claim route handler so the decision can
 * be unit tested without mounting the full requests router. Does not touch
 * the database itself -- resolvedCommunityId is returned for the caller to
 * persist, keeping this function's only side effect the (already isolated)
 * reverseGeocode lookup inside resolveCommunityIdForCoords().
 */
export async function resolveHelperClaimScope(params: {
  requestHubId: number | null;
  claimerCommunityId: number | null;
  claimerLat: number | null;
  claimerLng: number | null;
}): Promise<ClaimScopeDecision> {
  const { requestHubId, claimerCommunityId, claimerLat, claimerLng } = params;

  // Hub-scoped requests are already isolated by hub_id; the helper's own
  // community doesn't matter for scoping this payout.
  if (requestHubId != null) return { ok: true };

  const defaultCommunityId = await getDefaultCommunityId().catch(() => null);
  if (!isUnresolvedCommunityAssignment(claimerCommunityId, defaultCommunityId)) {
    return { ok: true };
  }

  const resolved =
    claimerLat != null && claimerLng != null
      ? await resolveCommunityIdForCoords(claimerLat, claimerLng).catch(() => null)
      : null;

  if (resolved != null) return { ok: true, resolvedCommunityId: resolved };

  return { ok: false, reason: "community_unresolved" };
}

/**
 * Idempotent community resolver for a fresh (lat, lng) fix.
 *
 * Registration and every subsequent GPS ping (PATCH /users/:id/location) call
 * this with the user's current coordinates. A valid county change is
 * authoritative: the pool and civic surfaces must move with the user.
 *
 * A verified US county creates its own community row on first use. A verified
 * non-US or incomplete place returns null; a provider outage is thrown.
 * Callers decide what null/throw mean for their surface: registration falls
 * back to the global bucket, while the location ping keeps the member's
 * existing assignment on both null and throw (only a verified county
 * change moves an already-assigned member).
 *
 * Returns null when no re-resolution was needed or possible, so callers can
 * distinguish "nothing to do" from "resolved to community X" without a
 * separate lookup.
 */
export async function resolveCommunityFromFreshLocation(
  params: {
    currentCommunityId: number | null;
    lat: number | null;
    lng: number | null;
  },
  options: { createIfMissing?: boolean } = {},
): Promise<number | null> {
  const { lat, lng } = params;
  if (lat == null || lng == null) return null;
  if (!isValidCoordinatePair(lat, lng)) return null;
  return resolveCommunityIdForCoords(lat, lng, {
    createIfMissing: options.createIfMissing ?? true,
  });
}

export type CommunityAssignmentDecision =
  | { ok: true }
  | { ok: false; reason: "clear_not_allowed" | "location_unverified" | "community_mismatch" };

/**
 * Decide whether a client-requested community assignment may be applied.
 *
 * A community determines which Community Pool backs a member's requests, so
 * it must follow the member's verified location — never a free client pick.
 * The only acceptable request is the community the server itself resolved
 * from the member's stored coordinates. Clearing the assignment is not a
 * client operation: like the location ping, a member keeps their assignment
 * until a verified county change moves them.
 */
export function decideVerifiedCommunityAssignment(params: {
  requestedCommunityId: number | null | undefined;
  resolvedCommunityId: number | null;
  hasStoredLocation: boolean;
}): CommunityAssignmentDecision {
  if (params.requestedCommunityId == null) return { ok: false, reason: "clear_not_allowed" };
  if (!params.hasStoredLocation || params.resolvedCommunityId == null) {
    return { ok: false, reason: "location_unverified" };
  }
  if (params.requestedCommunityId !== params.resolvedCommunityId) {
    return { ok: false, reason: "community_mismatch" };
  }
  return { ok: true };
}

/**
 * Compute the guaranteed minimum for a completed task.
 *
 * When `estimatedHours` is supplied (from `help_requests.estimated_hours`),
 * the floor is: max(flat_floor, estimatedHours × hourlyRate).
 * This makes the "livable wage" guarantee real math rather than a flat number
 * regardless of how long the job actually takes.
 *
 * When no hours estimate exists, falls back to the flat `pool_guaranteed_minimum`
 * setting so existing completed tasks are unchanged.
 */
// Hard-coded safety floor: if the DB is unavailable we never pay $0.
// This matches the seed value in migration 0024 ('5').
const GUARANTEED_MINIMUM_FALLBACK = 5;

/**
 * Compute the guaranteed minimum for a completed task, optionally scaled by:
 *   1. The helper's effective tenure tier (highest_tier_reached stickiness).
 *   2. The community's pool-health ratio (balance ÷ target_reserve, clamped to
 *      [0.5, 1.0]) — richer pools give bigger bonuses; depleted pools scale back
 *      without zeroing out helpers' bonuses entirely.
 *
 * Final minimum = hours_scaled_floor × tier_multiplier × pool_health_ratio
 *
 * This implements the roadmap spec: "the multiplier should depend on the amount
 * of funds in that particular community/county's pool — richer pools give bigger
 * bonuses, thinner pools scale it back to protect solvency."
 */
export async function getGuaranteedMinimum(
  estimatedHours?: number | null,
  helperId?: number | null,
): Promise<number> {
  try {
    const [row] = await db
      .select({ value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, "pool_guaranteed_minimum"))
      .limit(1);
    const parsed = row ? parseFloat(row.value) : NaN;
    // Fall back to seeded default ($5) when row is missing or unparseable.
    const flatFloor = Number.isFinite(parsed) && parsed >= 0 ? parsed : GUARANTEED_MINIMUM_FALLBACK;

    // Hours-scaled floor: take the GREATER of flat floor and hours × rate.
    // Pass helperId-resolved communityId so the per-county rate is used when set.
    let base = flatFloor;
    if (estimatedHours && estimatedHours > 0) {
      // Peek at the helper's community to honour their county's livable-wage rate.
      let helperCommunityId: number | null = null;
      if (helperId != null) {
        try {
          const [h] = await db
            .select({ community_id: usersTable.community_id })
            .from(usersTable)
            .where(eq(usersTable.id, helperId))
            .limit(1);
          helperCommunityId = h?.community_id ?? null;
        } catch (error) {
          logHandledFailure("community-pool.helper-community-lookup", error);
        }
      }
      const hourlyRate = await getHourlyMinimumRate(helperCommunityId);
      const hoursFloor = roundMoney(estimatedHours * hourlyRate);
      base = Math.max(flatFloor, hoursFloor);
    }

    // ── Tenure-tier wage multiplier + community pool-health ratio ─────────
    // Fetch the helper's tier and their community's target_reserve in one shot.
    // Falls back gracefully: tier → 1.0×, pool_health → 1.0× on any DB error.
    if (helperId != null) {
      try {
        const [helperRow] = await db
          .select({
            trust_score: usersTable.trust_score,
            help_count: usersTable.help_count,
            highest_tier_reached: usersTable.highest_tier_reached,
            community_id: usersTable.community_id,
          })
          .from(usersTable)
          .where(eq(usersTable.id, helperId))
          .limit(1);

        if (helperRow) {
          // Effective tier respects stickiness: max(computed, highest_tier_reached)
          const tier = getEffectiveTier(
            helperRow.trust_score ?? 0,
            helperRow.help_count ?? 0,
            await tierHistoryWithoutLeaderBonus(helperId, helperRow.highest_tier_reached),
          );
          // With rewards off, a tier (legacy or current) never changes pay.
          const tierMultiplier = isFeatureEnabled("REWARDS") ? getTierWageMultiplier(tier) : 1;

          // Community pool-health ratio
          // balance / target_reserve_amount, clamped to [0.5, 1.0]
          // - At 100 %+ funded → 1.0 (full tier bonus)
          // - At 50 % or below → 0.5 (half tier bonus; pool protected from over-drain)
          let poolHealthRatio = 1.0;
          try {
            const communityId = helperRow.community_id;
            // Fetch the balance scoped to this community (NULL community_id rows
            // are the historical "global" bucket — include them when no community
            // is set so legacy data is counted correctly).
            const [balRow] = await db
              .select({ balance: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8` })
              .from(communityPoolLedgerTable)
              .where(
                communityId != null
                  ? eq(communityPoolLedgerTable.community_id, communityId)
                  : sql`${communityPoolLedgerTable.community_id} IS NULL`
              );
            const balance = balRow?.balance ?? 0;

            if (communityId != null) {
              const [communityRow] = await db
                .select({ target_reserve_amount: communitiesTable.target_reserve_amount })
                .from(communitiesTable)
                .where(eq(communitiesTable.id, communityId))
                .limit(1);
              const target = communityRow?.target_reserve_amount ?? 10000;
              if (target > 0) {
                poolHealthRatio = Math.min(1.0, Math.max(0.5, balance / target));
              }
            } else {
              // Global pool: use pool_low_balance_threshold as a proxy for
              // "healthy" target (default $25 → above threshold = ratio 1.0)
              const [threshRow] = await db
                .select({ value: systemSettingsTable.value })
                .from(systemSettingsTable)
                .where(eq(systemSettingsTable.key, "pool_low_balance_threshold"))
                .limit(1);
              const threshold = threshRow ? parseFloat(threshRow.value) : 25;
              // Use 4× the low-balance threshold as the "healthy" target.
              // e.g. threshold=$25 → target=$100; balance ≥ $100 → full multiplier.
              const globalTarget = threshold * 4;
              if (globalTarget > 0) {
                poolHealthRatio = Math.min(1.0, Math.max(0.5, balance / globalTarget));
              }
            }
          } catch (error) {
            logHandledFailure("community-pool.health-lookup", error);
          }

          base = roundMoney(base * tierMultiplier * poolHealthRatio);
        }
      } catch (error) {
        logHandledFailure("community-pool.tier-and-health-lookup", error);
      }
    }

    return base;
  } catch {
    return GUARANTEED_MINIMUM_FALLBACK;
  }
}

export async function getPoolBalance(communityId?: number | null): Promise<number> {
  let query = db
    .select({ balance: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8` })
    .from(communityPoolLedgerTable);
  if (communityId != null) {
    query = query.where(eq(communityPoolLedgerTable.community_id, communityId)) as typeof query;
  }
  const result = await query;
  const row = Array.isArray(result) ? result[0] : undefined;
  return row?.balance ?? 0;
}

/**
 * Live sum of all hub-tagged ledger entries for a given hub — the
 * authoritative "how much is reserved for this hub right now" figure.
 * Positive credits (sponsor_contribution / hub pledges) minus debits
 * (helper_front / guaranteed_minimum spent on that hub's requests).
 *
 * This is the source of truth; diasporaHubsTable.reserved_balance is a
 * denormalised convenience column kept in step with this via
 * syncHubReservedBalance() inside the same transaction as every hub-tagged
 * ledger write.
 */
type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function getHubReservedBalance(hubId: number, tx: DbOrTx = db): Promise<number> {
  const [row] = await tx
    .select({ balance: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8` })
    .from(communityPoolLedgerTable)
    .where(eq(communityPoolLedgerTable.hub_id, hubId));
  return row?.balance ?? 0;
}

/** Keep diaspora_hubs.reserved_balance in sync with the live ledger sum. Call inside the same tx as the ledger write. */
export async function syncHubReservedBalance(hubId: number, tx: DbOrTx): Promise<void> {
  const balance = await getHubReservedBalance(hubId, tx);
  await tx
    .update(diasporaHubsTable)
    .set({ reserved_balance: String(roundMoney(balance)) })
    .where(eq(diasporaHubsTable.id, hubId));
}

/**
 * Total pool balance currently ring-fenced across ALL hubs (i.e. money
 * pledged to specific hubs that must not be spent on unrelated requests).
 * Used to compute the "unrestricted" balance available for non-hub-scoped
 * spending: unrestricted = totalBalance - sumOfAllPositiveHubReserves.
 */
async function getTotalHubReservedBalance(
  tx: DbOrTx = db,
  communityId?: number | null,
): Promise<number> {
  const [row] = await tx
    .select({ balance: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8` })
    .from(communityPoolLedgerTable)
    .where(
      communityId == null
        ? sql`${communityPoolLedgerTable.hub_id} IS NOT NULL`
        : sql`${communityPoolLedgerTable.hub_id} IS NOT NULL
          AND ${communityPoolLedgerTable.community_id} = ${communityId}`,
    );
  // Only positive reserves count as "locked away" — a hub that has gone
  // negative (shouldn't normally happen) doesn't free up extra global funds.
  const reserved = row?.balance ?? 0;
  return reserved > 0 ? reserved : 0;
}

async function getTotalGovernmentReservedBalance(
  tx: DbOrTx = db,
  communityId?: number | null,
): Promise<number> {
  const [row] = await tx
    .select({ balance: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8` })
    .from(communityPoolLedgerTable)
    .where(
      communityId == null
        ? sql`${communityPoolLedgerTable.government_budget_id} IS NOT NULL`
        : sql`${communityPoolLedgerTable.government_budget_id} IS NOT NULL
          AND ${communityPoolLedgerTable.community_id} = ${communityId}`,
    );
  const reserved = row?.balance ?? 0;
  return reserved > 0 ? reserved : 0;
}

/**
 * Pool balance available for general (non-ring-fenced) spending: total
 * ledger balance minus hub reserves and government-budget reserves.
 * This is the figure a new Pay It Forward pledge must be funded from.
 */
export async function getUnrestrictedPoolBalance(): Promise<number> {
  const [total, hubReserved, governmentReserved] = await Promise.all([
    getPoolBalance(),
    getTotalHubReservedBalance(),
    getTotalGovernmentReservedBalance(),
  ]);
  return roundMoney(total - hubReserved - governmentReserved);
}

interface PoolDebitParams {
  entryType: "helper_front" | "guaranteed_minimum" | "cancellation_adjustment" | "cancellation_reversal";
  amount: number; // positive dollars to pay OUT of the pool
  requestId: number;
  helperId: number;
  requestTitle: string;
  /** Community scope — written to the ledger row so per-community balance queries work. */
  communityId?: number | null;
  /**
   * Diaspora hub scope (migration 0057 ring-fencing). When the request being
   * paid out is tagged to a hub, pass its id so the debit is charged first
   * against that hub's ring-fenced reserve. When null/undefined, the debit
   * may ONLY draw from the unrestricted (non-hub-reserved) portion of the
   * pool — it must never spend down money pledged to a specific hub.
   */
  hubId?: number | null;
}

/** Outcome of a pool debit attempt — callers must distinguish these. */
export type PoolPayOutcome = "paid" | "insufficient" | "duplicate" | "error";

/**
 * Atomically debit the pool and credit the helper's benevolence_wallet.
 * Returns "paid" on success, "insufficient" when the pool can't cover it,
 * "duplicate" when this request was already fronted/minimum'd (unique partial
 * indexes make double-pay impossible), "error" on unexpected failure.
 */
export async function payHelperFromPool(params: PoolDebitParams): Promise<PoolPayOutcome> {
  const { entryType, requestId, helperId, requestTitle, communityId, hubId } = params;
  const amount = roundMoney(params.amount);
  if (amount <= 0) return "error";
  // New payouts must name their fund. A null community plus a null hub would
  // silently draw from the historical global bucket and can leak money across
  // counties, so fail closed instead.
  if (communityId == null && hubId == null) {
    logger.error({ request_id: requestId, helper_id: helperId, entry_type: entryType }, "Pool payout rejected: missing community or hub scope");
    return "error";
  }

  try {
    const outcome = await db.transaction(async (tx): Promise<PoolPayOutcome> => {
      // Serialize pool debits — balance check + debit must be atomic.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${POOL_LOCK_KEY})`);

      if (hubId != null && communityId != null) {
        const [hub] = await tx
          .select({ community_id: diasporaHubsTable.community_id })
          .from(diasporaHubsTable)
          .where(eq(diasporaHubsTable.id, hubId))
          .limit(1);
        if (!hub || (hub.community_id != null && hub.community_id !== communityId)) {
          logger.error({ request_id: requestId, hub_id: hubId, community_id: communityId }, "Pool payout rejected: hub/community scope mismatch");
          return "error";
        }
      }

      let balanceQuery = tx
        .select({ balance: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8` })
        .from(communityPoolLedgerTable);
      if (communityId != null) {
        balanceQuery = balanceQuery.where(eq(communityPoolLedgerTable.community_id, communityId)) as typeof balanceQuery;
      }
      const [balRow] = await balanceQuery;
      const balance = balRow?.balance ?? 0;

      // ── Ring-fencing guard (migration 0057) ──────────────────────────────
      // Money pledged to a specific diaspora hub may ONLY be spent on
      // requests tagged to that same hub. Concretely:
      //   - If this request IS hub-scoped, its spendable ceiling is that
      //     hub's own reserved balance (never more, even if the global pool
      //     has more cash — otherwise a hub could overdraw by borrowing
      //     against money reserved for a *different* hub).
      //   - If this request is NOT hub-scoped, it may only draw from the
      //     UNRESTRICTED portion of the pool (global balance minus the sum of
      //     every hub's positive reserve) — it must never dip into money
      //     earmarked for a hub in crisis.
      let spendableCeiling = balance;
      if (hubId != null) {
        spendableCeiling = await getHubReservedBalance(hubId, tx);
        const [activeCommitments] = await tx.select({
          amount: sql<number>`COALESCE(SUM(
            COALESCE(${requestsTable.pay_it_forward_amount}, 0) +
            GREATEST(
              LEAST(COALESCE(${requestsTable.pay_it_forward_amount}, 0) * 0.1, 10),
              LEAST(COALESCE(${requestsTable.pay_it_forward_amount}, 0) * 0.25, 15)
            )
          ), 0)::float8`,
        }).from(requestsTable).where(and(
          eq(requestsTable.payment_type, "pay_it_forward"),
          eq(requestsTable.hub_id, hubId),
          ne(requestsTable.id, requestId),
          inArray(requestsTable.status, ["open", "claimed", "en_route", "arrived"]),
        ));
        const [reviewCommitments] = await tx.select({
          amount: sql<number>`COALESCE(SUM(
            ${requestCancellationSettlementsTable.gross_cents} / 100.0 +
            GREATEST(
              LEAST(${requestCancellationSettlementsTable.gross_cents} * 0.001, 10),
              LEAST(${requestCancellationSettlementsTable.gross_cents} * 0.0025, 15)
            )
          ), 0)::float8`,
        }).from(requestCancellationSettlementsTable)
          .innerJoin(requestsTable, eq(requestsTable.id, requestCancellationSettlementsTable.request_id))
          .where(and(
            eq(requestsTable.payment_type, "pay_it_forward"),
            eq(requestsTable.hub_id, hubId),
            ne(requestCancellationSettlementsTable.request_id, requestId),
            inArray(requestCancellationSettlementsTable.status, ["needs_review", "dispute_pending", "disputed", "appeal_pending", "processing", "payout_pending", "failed"]),
          ));
        spendableCeiling -= (activeCommitments?.amount ?? 0) + (reviewCommitments?.amount ?? 0);
        if (toCents(spendableCeiling) < toCents(amount)) {
          logger.warn(
            { request_id: requestId, helper_id: helperId, hub_id: hubId, hub_balance: spendableCeiling, needed: amount, entry_type: entryType },
            "Hub-reserved pool balance insufficient — payment skipped (ring-fenced)"
          );
          return "insufficient";
        }
      } else {
        const totalReserved = await getTotalHubReservedBalance(tx, communityId);
        const governmentReserved = await getTotalGovernmentReservedBalance(tx, communityId);
        const [activeCommitments] = await tx.select({
          amount: sql<number>`COALESCE(SUM(
            COALESCE(${requestsTable.pay_it_forward_amount}, 0) +
            GREATEST(
              LEAST(COALESCE(${requestsTable.pay_it_forward_amount}, 0) * 0.1, 10),
              LEAST(COALESCE(${requestsTable.pay_it_forward_amount}, 0) * 0.25, 15)
            )
          ), 0)::float8`,
        }).from(requestsTable).innerJoin(usersTable, eq(usersTable.id, requestsTable.requester_id)).where(and(
          eq(requestsTable.payment_type, "pay_it_forward"),
          eq(usersTable.community_id, communityId!),
          ne(requestsTable.id, requestId),
          inArray(requestsTable.status, ["open", "claimed", "en_route", "arrived"]),
        ));
        const [reviewCommitments] = await tx.select({
          amount: sql<number>`COALESCE(SUM(
            ${requestCancellationSettlementsTable.gross_cents} / 100.0 +
            GREATEST(
              LEAST(${requestCancellationSettlementsTable.gross_cents} * 0.001, 10),
              LEAST(${requestCancellationSettlementsTable.gross_cents} * 0.0025, 15)
            )
          ), 0)::float8`,
        }).from(requestCancellationSettlementsTable)
          .innerJoin(requestsTable, eq(requestsTable.id, requestCancellationSettlementsTable.request_id))
          .innerJoin(usersTable, eq(usersTable.id, requestsTable.requester_id))
          .where(and(
            eq(requestsTable.payment_type, "pay_it_forward"),
            eq(usersTable.community_id, communityId!),
            ne(requestCancellationSettlementsTable.request_id, requestId),
            inArray(requestCancellationSettlementsTable.status, ["needs_review", "dispute_pending", "disputed", "appeal_pending", "processing", "payout_pending", "failed"]),
          ));
        const pifReserved = (activeCommitments?.amount ?? 0) + (reviewCommitments?.amount ?? 0);
        const unrestricted = balance - totalReserved - governmentReserved - pifReserved;
        if (toCents(unrestricted) < toCents(amount)) {
          logger.warn(
            { request_id: requestId, helper_id: helperId, balance, total_hub_reserved: totalReserved, total_government_reserved: governmentReserved, total_pif_reserved: pifReserved, unrestricted, needed: amount, entry_type: entryType },
            "Unrestricted pool balance insufficient — hub and government reserves are ring-fenced off"
          );
          return "insufficient";
        }
      }

      // Debit the pool. The partial unique indexes on (request_id) for
      // helper_front / guaranteed_minimum throw on duplicates, aborting the
      // transaction — no double-pay possible.
      // community_id is written here so per-community balance queries in
      // getGuaranteedMinimum() see real data, not all-NULL rows.
      // hub_id is written when the request is hub-scoped so this debit nets
      // against that hub's ring-fenced reserve going forward.
      await tx.insert(communityPoolLedgerTable).values({
        entry_type: entryType,
        amount: -amount,
        request_id: requestId,
        user_id: helperId,
        community_id: communityId ?? null,
        hub_id: hubId ?? null,
        notes:
          entryType === "helper_front"
            ? `Pool fronted helper payment for: ${requestTitle}`
            : entryType === "cancellation_adjustment"
              ? `Cancellation settlement adjustment for: ${requestTitle}`
              : entryType === "cancellation_reversal"
                ? `Cancellation settlement reversal for: ${requestTitle}`
              : `Guaranteed minimum for completed task: ${requestTitle}`,
      });

      if (hubId != null) {
        await syncHubReservedBalance(hubId, tx);
      }

      // Credit the helper's Goodwill Fund
      await tx
        .update(usersTable)
        .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} + ${amount}` })
        .where(eq(usersTable.id, helperId));

      // Helper-visible ledger entry
      await tx.insert(transactionsTable).values({
        user_id: helperId,
        request_id: requestId,
        type: "pledge_received",
        amount,
        description:
          entryType === "helper_front"
            ? `Community Pool paid you now for: ${requestTitle}`
            : entryType === "cancellation_adjustment"
              ? `Community Pool cancellation settlement: ${requestTitle}`
              : entryType === "cancellation_reversal"
                ? `Cancellation settlement reversal: ${requestTitle}`
                : `Community Pool thank-you minimum: ${requestTitle}`,
      });

      return "paid";
    });
    if (outcome === "paid") {
      void maybeAlertLowBalance();
    }
    return outcome;
  } catch (err: unknown) {
    // Unique-violation = already paid for this request — safe skip, no retry needed
    const code = (err as { code?: string })?.code;
    if (code === "23505") {
      logger.warn({ request_id: requestId, entry_type: entryType }, "Pool entry already exists for request — skipped duplicate");
      return "duplicate";
    }
    logger.error({ err, request_id: requestId, helper_id: helperId }, "Pool payment failed");
    return "error";
  }
}

export async function reverseCancellationPoolPayout(params: {
  requestId: number;
  helperId: number;
  amount: number;
  requestTitle: string;
  hubId?: number | null;
  operationKey?: string;
}): Promise<PoolPayOutcome> {
  const amount = roundMoney(params.amount);
  if (amount <= 0) return "error";
  try {
    return await db.transaction(async (tx): Promise<PoolPayOutcome> => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${POOL_LOCK_KEY})`);
      const [existing] = await tx.select({
        id: communityPoolLedgerTable.id,
        amount: communityPoolLedgerTable.amount,
        user_id: communityPoolLedgerTable.user_id,
      })
        .from(communityPoolLedgerTable)
        .where(params.operationKey
          ? eq(communityPoolLedgerTable.operation_key, params.operationKey)
          : and(
              eq(communityPoolLedgerTable.request_id, params.requestId),
              eq(communityPoolLedgerTable.entry_type, "cancellation_reversal"),
            ))
        .limit(1);
      if (existing) {
        return roundMoney(existing.amount) === amount && existing.user_id === params.helperId
          ? "duplicate"
          : "error";
      }
      const [helper] = await tx.select({ community_id: usersTable.community_id })
        .from(usersTable)
        .where(eq(usersTable.id, params.helperId))
        .limit(1);
      if (!helper) return "error";
      const [wallet] = await tx.update(usersTable)
        .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} - ${amount}` })
        .where(and(
          eq(usersTable.id, params.helperId),
          sql`${usersTable.benevolence_wallet} >= ${amount}`,
        ))
        .returning({ id: usersTable.id });
      if (!wallet) return "insufficient";
      await tx.insert(communityPoolLedgerTable).values({
        entry_type: "cancellation_reversal",
        operation_key: params.operationKey ?? null,
        amount,
        request_id: params.requestId,
        user_id: params.helperId,
        community_id: helper.community_id ?? null,
        hub_id: params.hubId ?? null,
        notes: `Reversed a disputed cancellation payment for: ${params.requestTitle}`,
      });
      await tx.insert(transactionsTable).values({
        user_id: params.helperId,
        request_id: params.requestId,
        type: "cancellation_adjustment",
        amount: -amount,
        description: `Cancellation settlement reversal: ${params.requestTitle}`,
      });
      if (params.hubId != null) await syncHubReservedBalance(params.hubId, tx);
      return "paid";
    });
  } catch (err) {
    logger.error({ err, request_id: params.requestId, helper_id: params.helperId }, "Cancellation pool payout reversal failed");
    return "error";
  }
}

/** One helper's share of a split pool payment. Shares must be pre-rounded to cents and sum to totalAmount. */
export interface HelperShare {
  helperId: number;
  amount: number;
}

/**
 * Multi-helper variant of payHelperFromPool: ONE pool ledger debit for the
 * full amount (respecting the same partial-unique-index-on-request_id
 * duplicate guard as the single-helper path), but the money is credited
 * across every helper who worked the request — split proportionally by
 * whatever `shares` the caller computed (equal split by default; see
 * requests.ts completion handler).
 *
 * This is the real payment-splitting feature: co-helpers previously got
 * only a flat +1 goodwill credit while the primary helper kept the entire
 * pledge. Now every helper who coordinated on a request gets a genuine cut
 * of the money, not just a goodwill point. The goodwill bump is unaffected
 * and still applied separately in requests.ts.
 *
 * Only used for entryType "helper_front" (the pay-it-forward pledge itself).
 * Guaranteed-minimum top-ups intentionally stay primary-helper-only — see
 * the comment at that call site for why.
 */
export async function payHelpersFromPool(params: {
  entryType: "helper_front" | "guaranteed_minimum";
  requestId: number;
  requestTitle: string;
  shares: HelperShare[];
  communityId?: number | null;
  hubId?: number | null;
}): Promise<PoolPayOutcome> {
  const { entryType, requestId, requestTitle, communityId, hubId } = params;
  const shares = params.shares
    .map((s) => ({ helperId: s.helperId, amount: roundMoney(s.amount) }))
    .filter((s) => s.amount > 0);
  if (shares.length === 0) return "error";
  const totalAmount = roundMoney(shares.reduce((sum, s) => sum + s.amount, 0));
  if (totalAmount <= 0) return "error";
  if (communityId == null && hubId == null) {
    logger.error({ request_id: requestId, entry_type: entryType }, "Split pool payout rejected: missing community or hub scope");
    return "error";
  }
  const primaryHelperId = shares[0].helperId;

  try {
    const outcome = await db.transaction(async (tx): Promise<PoolPayOutcome> => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${POOL_LOCK_KEY})`);

      if (hubId != null && communityId != null) {
        const [hub] = await tx
          .select({ community_id: diasporaHubsTable.community_id })
          .from(diasporaHubsTable)
          .where(eq(diasporaHubsTable.id, hubId))
          .limit(1);
        if (!hub || (hub.community_id != null && hub.community_id !== communityId)) {
          logger.error({ request_id: requestId, hub_id: hubId, community_id: communityId }, "Split pool payout rejected: hub/community scope mismatch");
          return "error";
        }
      }

      let balanceQuery = tx
        .select({ balance: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8` })
        .from(communityPoolLedgerTable);
      if (communityId != null) {
        balanceQuery = balanceQuery.where(eq(communityPoolLedgerTable.community_id, communityId)) as typeof balanceQuery;
      }
      const [balRow] = await balanceQuery;
      const balance = balRow?.balance ?? 0;

      let spendableCeiling = balance;
      if (hubId != null) {
        spendableCeiling = await getHubReservedBalance(hubId, tx);
        if (toCents(spendableCeiling) < toCents(totalAmount)) {
          logger.warn(
            { request_id: requestId, hub_id: hubId, hub_balance: spendableCeiling, needed: totalAmount, entry_type: entryType },
            "Hub-reserved pool balance insufficient for split payment — skipped (ring-fenced)"
          );
          return "insufficient";
        }
      } else {
        const totalReserved = await getTotalHubReservedBalance(tx, communityId);
        const governmentReserved = await getTotalGovernmentReservedBalance(tx, communityId);
        const unrestricted = balance - totalReserved - governmentReserved;
        if (toCents(unrestricted) < toCents(totalAmount)) {
          logger.warn(
            { request_id: requestId, balance, total_hub_reserved: totalReserved, total_government_reserved: governmentReserved, unrestricted, needed: totalAmount, entry_type: entryType },
            "Unrestricted pool balance insufficient for split payment — restricted reserves are ring-fenced"
          );
          return "insufficient";
        }
      }

      // Single ledger debit for the whole amount — same partial unique index
      // (entry_type, request_id) as the solo-helper path, so a request can
      // still only be fronted once no matter how many helpers split it.
      await tx.insert(communityPoolLedgerTable).values({
        entry_type: entryType,
        amount: -totalAmount,
        request_id: requestId,
        user_id: primaryHelperId,
        community_id: communityId ?? null,
        hub_id: hubId ?? null,
        notes:
          shares.length > 1
            ? `Pool fronted split payment across ${shares.length} helpers for: ${requestTitle}`
            : `Pool fronted helper payment for: ${requestTitle}`,
      });

      if (hubId != null) {
        await syncHubReservedBalance(hubId, tx);
      }

      for (const share of shares) {
        await tx
          .update(usersTable)
          .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} + ${share.amount}` })
          .where(eq(usersTable.id, share.helperId));

        await tx.insert(transactionsTable).values({
          user_id: share.helperId,
          request_id: requestId,
          type: "pledge_received",
          amount: share.amount,
          description:
            shares.length > 1
              ? `Your share of the Community Pool payment for: ${requestTitle}`
              : `Community Pool paid you now for: ${requestTitle}`,
        });
      }

      return "paid";
    });
    if (outcome === "paid") {
      void maybeAlertLowBalance();
    }
    return outcome;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "23505") {
      logger.warn({ request_id: requestId, entry_type: entryType }, "Pool entry already exists for request — skipped duplicate (split payment)");
      return "duplicate";
    }
    logger.error({ err, request_id: requestId }, "Split pool payment failed");
    return "error";
  }
}

/** Has the pool fronted this request's helper payment? */
export async function wasRequestFronted(requestId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: communityPoolLedgerTable.id })
    .from(communityPoolLedgerTable)
    .where(
      sql`${communityPoolLedgerTable.request_id} = ${requestId} AND ${communityPoolLedgerTable.entry_type} = 'helper_front'`
    )
    .limit(1);
  return !!row;
}

/** Record a repayment flowing back into the pool (requester repaid a fronted pledge). */
export async function recordPoolRepayment(params: {
  amount: number;
  requestId: number;
  requesterId: number | null;
  stripePaymentIntentId?: string;
  /** Community scope — must match the original debit's community_id so per-community
   *  balance queries remain accurate when the repayment arrives. */
  communityId?: number | null;
  hubId?: number | null;
}): Promise<void> {
  const { requestId, requesterId, stripePaymentIntentId, communityId, hubId } = params;
  const amount = roundMoney(params.amount);
  if (amount <= 0) return;
  if (communityId == null && hubId == null) {
    throw new Error("Pool repayment requires the original community or hub scope");
  }
  await db.insert(communityPoolLedgerTable).values({
    entry_type: "pledge_repayment",
    amount,
    request_id: requestId,
    user_id: requesterId,
    community_id: communityId ?? null,
    hub_id: hubId ?? null,
    stripe_payment_intent_id: stripePaymentIntentId ?? null,
    notes: "Requester repaid a pool-fronted pledge — pool replenished",
  });
}

/**
 * Queue a guaranteed minimum the pool couldn't cover. The backfill worker
 * retries these FIFO whenever the pool is replenished — no helper silently
 * loses their guarantee. Unique index on request_id = queue-once.
 */
export async function queuePendingMinimum(params: {
  requestId: number;
  helperId: number;
  amount: number;
  requestTitle: string;
  communityId?: number | null;
  hubId?: number | null;
}): Promise<void> {
  const amount = roundMoney(params.amount);
  if (amount <= 0) return;
  try {
    await db
      .insert(poolPendingMinimumsTable)
      .values({
        request_id: params.requestId,
        helper_id: params.helperId,
        amount,
        request_title: params.requestTitle,
        community_id: params.communityId ?? null,
        hub_id: params.hubId ?? null,
      })
      .onConflictDoNothing();
    logger.warn(
      { request_id: params.requestId, helper_id: params.helperId, amount },
      "Guaranteed minimum QUEUED — pool balance insufficient, will backfill when replenished"
    );
  } catch (err) {
    logger.error({ err, request_id: params.requestId }, "Failed to queue pending minimum");
  }
}

/**
 * Backfill queued guaranteed minimums (FIFO) while the pool can cover them.
 * Called after every pool credit (contribution / repayment) and by the
 * interval worker as a safety net. Returns how many were paid.
 */
export async function processPendingMinimums(): Promise<number> {
  if (!(await isPoolEnabled())) return 0;

  let paidCount = 0;
  try {
    const pending = await db
      .select()
      .from(poolPendingMinimumsTable)
      .where(eq(poolPendingMinimumsTable.status, "pending"))
      .orderBy(asc(poolPendingMinimumsTable.created_at), asc(poolPendingMinimumsTable.id))
      .limit(50);

    // FIFO is guaranteed within each isolated fund, not across every
    // community/hub in the platform. A depleted community must not block a
    // different community whose pool can cover its older obligation.
    for (const queue of groupPendingMinimumsByScope(pending)) {
      for (const row of queue) {
        const outcome = await payHelperFromPool({
          entryType: "guaranteed_minimum",
          amount: row.amount,
          requestId: row.request_id,
          helperId: row.helper_id,
          requestTitle: row.request_title,
          communityId: row.community_id,
          hubId: row.hub_id,
        });

        if (outcome === "paid" || outcome === "duplicate") {
          // duplicate = a minimum already exists for this request — mark satisfied
          await db
            .update(poolPendingMinimumsTable)
            .set({ status: "paid", paid_at: new Date() })
            .where(eq(poolPendingMinimumsTable.id, row.id));
          if (outcome === "paid") {
            paidCount++;
            logger.info(
              { request_id: row.request_id, helper_id: row.helper_id, amount: row.amount },
              "Backfilled guaranteed minimum from replenished pool"
            );
            // Lazy import avoids a circular dependency (routes/push imports lib modules)
            const { sendPushToUser } = await import("../routes/push");
            sendPushToUser(row.helper_id, {
              title: "💙 Community Pool Thank-You (backfilled)",
              body: `The pool was replenished — $${row.amount.toFixed(2)} was just added to your Goodwill Fund for: "${row.request_title}".`,
              requestId: row.request_id,
              notifType: "wallet" as const,
            }).catch(err => logger.warn({ err, helper_id: row.helper_id }, "sendPushToUser (backfill): non-critical side effect failed — continuing"));
          }
        } else if (outcome === "insufficient") {
          // FIFO within this scope: stop this queue, but keep processing every
          // other scope independently.
          break;
        }
        // "error": leave pending, move on next cycle
      }
    }

    if (paidCount > 0) {
      const balance = await getPoolBalance();
      broadcast({ type: "pool_updated", payload: { balance } });
    }
  } catch (err) {
    logger.error({ err }, "processPendingMinimums failed");
  }
  return paidCount;
}

// ── Low-balance admin alert ──────────────────────────────────────────────────

const LOW_BALANCE_ALERT_INTERVAL_MS = 6 * 60 * 60 * 1000; // at most once per 6h
const LOW_BALANCE_ALERT_SETTING_KEY = "pool_low_balance_last_alerted_at";
// Distinct from the pool-debit lock and the Griot per-user lock.
const LOW_BALANCE_ALERT_LOCK_KEY = 727504;

/**
 * Tunable reserve policy used by both global and community-scoped pool
 * health. These settings intentionally do not change the per-contribution
 * $1–$10,000 validation limits.
 */
export async function getPoolReservePolicy(): Promise<{
  helpersCovered: number;
  guaranteedHours: number;
  safetyMultiplier: number;
}> {
  const defaults = { helpersCovered: 10, guaranteedHours: 4, safetyMultiplier: 1.25 };
  try {
    const rows = await db
      .select({ key: systemSettingsTable.key, value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(
        sql`${systemSettingsTable.key} IN ('pool_reserve_helpers_covered', 'pool_reserve_guaranteed_hours', 'pool_reserve_safety_multiplier')`,
      );
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    const helpersCovered = Number.parseFloat(byKey["pool_reserve_helpers_covered"] ?? "");
    const guaranteedHours = Number.parseFloat(byKey["pool_reserve_guaranteed_hours"] ?? "");
    const safetyMultiplier = Number.parseFloat(byKey["pool_reserve_safety_multiplier"] ?? "");
    return {
      helpersCovered: Number.isFinite(helpersCovered) && helpersCovered > 0 ? helpersCovered : defaults.helpersCovered,
      guaranteedHours: Number.isFinite(guaranteedHours) && guaranteedHours > 0 ? guaranteedHours : defaults.guaranteedHours,
      safetyMultiplier: Number.isFinite(safetyMultiplier) && safetyMultiplier >= 1 ? safetyMultiplier : defaults.safetyMultiplier,
    };
  } catch (err) {
    logger.error({ err }, "community-pool: reserve policy lookup failed — using defaults");
    return defaults;
  }
}

export async function getLowBalanceThreshold(): Promise<number> {
  try {
    const [row] = await db
      .select({ value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, "pool_low_balance_threshold"))
      .limit(1);
    const parsed = row ? parseFloat(row.value) : NaN;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 25;
  } catch {
    return 25;
  }
}

/**
 * Claim the shared cooldown atomically so multiple API workers or a restarted
 * process cannot each send the same low-balance warning.
 */
async function claimLowBalanceAlertWindow(now: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LOW_BALANCE_ALERT_LOCK_KEY})`);
    const [row] = await tx
      .select({ value: systemSettingsTable.value })
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, LOW_BALANCE_ALERT_SETTING_KEY))
      .limit(1);
    const lastAlertAt = Number(row?.value);
    if (
      Number.isFinite(lastAlertAt) &&
      lastAlertAt > 0 &&
      now - lastAlertAt < LOW_BALANCE_ALERT_INTERVAL_MS
    ) {
      return false;
    }

    await tx
      .insert(systemSettingsTable)
      .values({ key: LOW_BALANCE_ALERT_SETTING_KEY, value: String(now) })
      .onConflictDoUpdate({
        target: systemSettingsTable.key,
        set: { value: String(now), updated_at: new Date(now) },
      });
    return true;
  });
}

/**
 * If the pool balance is below the alert threshold, warn admins: warn-level
 * log, `pool_low_balance` WS broadcast (admin-only audience at dispatch),
 * and a push to every active approved admin. A bare is_admin row may be
 * pending/denied/suspended, so standing is checked before the exact pool
 * balance is pushed to it.
 * The six-hour cooldown is stored in system_settings and claimed under a
 * PostgreSQL advisory lock, so it is shared across workers and restarts.
 */
export async function maybeAlertLowBalance(): Promise<void> {
  try {
    const [balance, threshold] = await Promise.all([getPoolBalance(), getLowBalanceThreshold()]);
    if (toCents(balance) >= toCents(threshold)) return;
    if (!(await claimLowBalanceAlertWindow(Date.now()))) return;

    logger.warn({ balance, threshold }, "COMMUNITY POOL LOW BALANCE — guaranteed minimums at risk");
    broadcast({ type: "pool_low_balance", payload: { balance, threshold } });

    const adminsResult = await db
      .select({
        id: usersTable.id,
        is_admin: usersTable.is_admin,
        approval_status: usersTable.approval_status,
        is_suspended: usersTable.is_suspended,
        trust_score: usersTable.trust_score,
        deletion_status: usersTable.deletion_status,
      })
      .from(usersTable)
      .where(eq(usersTable.is_admin, true));
    const admins = (Array.isArray(adminsResult) ? adminsResult : [])
      .filter((admin) => isActiveApprovedAdmin(admin));
    // Lazy import avoids a circular dependency (routes/push imports lib modules)
    const { sendPushToUser } = await import("../routes/push");
    for (const admin of admins) {
      sendPushToUser(admin.id, {
        title: "⚠️ Community Pool low balance",
        body: `Pool balance is $${balance.toFixed(2)} (threshold $${threshold.toFixed(2)}). Guaranteed minimums may be queued until the pool is replenished.`,
        // Operational alert to admins, not a personal wallet update: an
        // admin who turned wallet updates off must still learn the pool
        // can no longer cover guaranteed minimums.
        notifType: "admin_alerts" as const,
      }).catch(err => logger.warn({ err, admin_id: admin.id }, "sendPushToUser (admin low-balance): non-critical side effect failed — continuing"));
    }
  } catch (err) {
    logger.error({ err }, "maybeAlertLowBalance failed");
  }
}

/** Record a sponsor contribution into the pool. */
export async function recordPoolContribution(params: {
  amount: number;
  userId: number | null;
  stripePaymentIntentId?: string;
  notes?: string;
  governmentSponsorId?: number;
  /** Community this contribution is designated for. Required for non-General-Fund money. */
  communityId?: number | null;
  /**
   * Diaspora hub scope (migration 0057 ring-fencing). When set, this
   * contribution is earmarked for that hub only — payHelperFromPool() will
   * refuse to spend it on requests that aren't tagged to the same hub_id.
   * Null = unrestricted/global pool contribution.
   */
  hubId?: number | null;
  /**
   * Optional personal History attribution. Government sponsor funding keeps
   * its ledger/audit user_id but can opt out of attributing the admin who
   * recorded it as the contributor.
   */
  historyUserId?: number | null;
  settlement?: PoolContributionSettlement;
}): Promise<boolean> {
  const {
    userId,
    stripePaymentIntentId,
    notes,
    governmentSponsorId,
    communityId,
    hubId,
    historyUserId = userId,
    settlement,
  } = params;
  if (settlement) {
    return (
      await recordPoolContributionSettlement({
        settlement,
        userId,
        historyUserId,
        communityId,
        notes,
      })
    ).recorded;
  }
  const amount = roundMoney(params.amount);
  if (amount <= 0) return false;
  if (communityId == null) {
    throw new Error("Pool contribution requires an explicit community scope");
  }
  try {
    await db.transaction(async (tx) => {
      const [ledgerEntry] = await tx.insert(communityPoolLedgerTable).values({
        entry_type: "sponsor_contribution",
        amount,
        user_id: userId,
        community_id: communityId ?? null,
        hub_id: hubId ?? null,
        stripe_payment_intent_id: stripePaymentIntentId ?? null,
        notes: notes ?? "Sponsor contribution to the Community Pool",
        government_sponsor_id: governmentSponsorId ?? null,
      }).returning({ id: communityPoolLedgerTable.id });
      if (hubId != null) {
        await syncHubReservedBalance(hubId, tx);
      }
      if (historyUserId != null) {
        await tx.insert(transactionsTable).values({
          user_id: historyUserId,
          type: "pool_contribution",
          amount,
          description: `You contributed $${amount.toFixed(2)} to the Community Pool`,
          related_pool_ledger_id: ledgerEntry?.id ?? null,
        });
      }
    });
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "23505") {
      // Webhook retry — contribution already recorded for this payment intent
      logger.info({ stripe_pi: stripePaymentIntentId }, "Pool contribution already recorded — webhook retry ignored");
      return false;
    }
    throw err;
  }
}

export interface PoolContributionSettlement {
  stripePaymentIntentId: string;
  stripeChargeId: string;
  stripeBalanceTransactionId: string;
  stripeClimateTransactionId?: string | null;
  grossAmountCents: number;
  stripeFeeCents: number;
  climateContributionCents: number;
  netAmountCents: number;
  currency: string;
  settlementStatus: "pending" | "available" | "paid_out" | "failed";
  availableOn: Date | null;
  stripeLivemode: boolean;
}

/**
 * Record a Stripe settlement and its spendable net amount. If an older repair
 * already posted the gross amount, append a balancing adjustment instead of
 * mutating the append-only pool ledger.
 */
export async function recordPoolContributionSettlement(params: {
  settlement: PoolContributionSettlement;
  userId: number | null;
  historyUserId?: number | null;
  communityId?: number | null;
  governmentSponsorId?: number | null;
  governmentBudgetId?: number | null;
  /** Explicit opt-in for the platform-wide anonymous General Fund. */
  poolDestination?: "general";
  notes?: string;
}): Promise<{ recorded: boolean; alreadyRecorded: boolean; ledgerId: number | null }> {
  const {
    settlement,
    userId,
    historyUserId = userId,
    communityId,
    governmentSponsorId,
    governmentBudgetId,
    poolDestination,
    notes,
  } = params;
  // Automatic Stripe processing must never confirm a Niakofa payout.
  if ((settlement as { settlementStatus: string }).settlementStatus === "paid_out") {
    throw new Error(
      "recordPoolContributionSettlement() cannot set settlement_status='paid_out'. " +
      "Use the explicit operator payout workflow after verification and availability.",
    );
  }
  if (settlement.grossAmountCents <= 0 || settlement.netAmountCents < 0) {
    throw new Error("Invalid Stripe settlement amounts");
  }
  if (communityId == null && poolDestination !== "general") {
    throw new Error("Pool settlement requires an explicit community or General Fund destination");
  }
  if (
    !isPoolSettlementAccountingInvariant({
      grossAmountCents: settlement.grossAmountCents,
      stripeFeeCents: settlement.stripeFeeCents,
      climateContributionCents: settlement.climateContributionCents,
      netAmountCents: settlement.netAmountCents,
    })
  ) {
    if (
      !Number.isSafeInteger(settlement.grossAmountCents) ||
      !Number.isSafeInteger(settlement.stripeFeeCents) ||
      settlement.stripeFeeCents < 0 ||
      !Number.isSafeInteger(settlement.climateContributionCents) ||
      settlement.climateContributionCents < 0 ||
      !Number.isSafeInteger(settlement.netAmountCents) ||
      settlement.grossAmountCents <= 0 ||
      settlement.netAmountCents < 0
    ) {
      throw new Error("Invalid Stripe settlement amounts");
    }
    throw new Error("Stripe settlement gross, fee, Climate deduction, and net do not reconcile");
  }

  try {
    return await db.transaction(async (tx) => {
      const [existingEvent] = await tx
        .select({ id: communityPoolFinancialEventsTable.id })
        .from(communityPoolFinancialEventsTable)
        .where(eq(communityPoolFinancialEventsTable.stripe_payment_intent_id, settlement.stripePaymentIntentId))
        .limit(1);
      if (existingEvent) return { recorded: false, alreadyRecorded: true, ledgerId: null };

      const [existingLedger] = await tx
        .select({
          id: communityPoolLedgerTable.id,
          amount: communityPoolLedgerTable.amount,
          government_budget_id: communityPoolLedgerTable.government_budget_id,
        })
        .from(communityPoolLedgerTable)
        .where(eq(communityPoolLedgerTable.stripe_payment_intent_id, settlement.stripePaymentIntentId))
        .limit(1);

      let ledgerId = existingLedger?.id ?? null;
      if (!existingLedger) {
        const [ledgerEntry] = await tx.insert(communityPoolLedgerTable).values({
          entry_type: "sponsor_contribution",
          amount: roundMoney(settlement.netAmountCents / 100),
          user_id: userId,
          community_id: communityId ?? null,
          government_sponsor_id: governmentSponsorId ?? null,
          government_budget_id: governmentBudgetId ?? null,
          stripe_payment_intent_id: settlement.stripePaymentIntentId,
          notes: notes ?? (governmentBudgetId != null
            ? "Municipal budget receipt via Stripe (restricted)"
            : "Sponsor contribution via Stripe"),
        }).returning({ id: communityPoolLedgerTable.id });
        ledgerId = ledgerEntry?.id ?? null;
      } else {
        const adjustment = roundMoney(settlement.netAmountCents / 100 - Number(existingLedger.amount));
        if (adjustment !== 0) {
          await tx.insert(communityPoolLedgerTable).values({
            entry_type: "adjustment",
            amount: adjustment,
            user_id: userId,
            community_id: communityId ?? null,
            government_sponsor_id: governmentSponsorId ?? null,
            government_budget_id: governmentBudgetId ?? existingLedger.government_budget_id ?? null,
            notes: `Settlement adjustment for Stripe PaymentIntent ${settlement.stripePaymentIntentId}`,
          });
        }
      }

      if (!ledgerId) throw new Error("Pool settlement could not create or find a ledger entry");
      const [financialEvent] = await tx.insert(communityPoolFinancialEventsTable).values({
        community_pool_ledger_id: ledgerId,
        user_id: userId,
        community_id: communityId ?? null,
        stripe_payment_intent_id: settlement.stripePaymentIntentId,
        stripe_charge_id: settlement.stripeChargeId,
        stripe_balance_transaction_id: settlement.stripeBalanceTransactionId,
        stripe_climate_transaction_id: settlement.stripeClimateTransactionId ?? null,
        gross_amount_cents: settlement.grossAmountCents,
        stripe_fee_cents: settlement.stripeFeeCents,
        climate_contribution_cents: settlement.climateContributionCents,
        net_amount_cents: settlement.netAmountCents,
        currency: settlement.currency,
        stripe_verification_status: "verified",
        stripe_verified_at: new Date(),
        settlement_status: settlement.settlementStatus,
        available_on: settlement.availableOn,
        stripe_livemode: settlement.stripeLivemode,
      }).returning({ id: communityPoolFinancialEventsTable.id });

      // History is a linked projection of the authoritative pool records.
      // Update a pre-existing row when this is a settlement correction so the
      // contributor sees one accurate activity item, not a duplicate line.
      if (historyUserId != null) {
        const grossAmount = roundMoney(settlement.grossAmountCents / 100);
        const metadata = {
          gross_amount_cents: settlement.grossAmountCents,
          stripe_fee_cents: settlement.stripeFeeCents,
          climate_contribution_cents: settlement.climateContributionCents,
          net_amount_cents: settlement.netAmountCents,
          currency: settlement.currency,
          stripe_verification_status: "verified",
          stripe_verified_at: new Date(),
          settlement_status: settlement.settlementStatus,
          available_on: settlement.availableOn,
        };
        const [existingHistory] = await tx
          .select({ id: transactionsTable.id })
          .from(transactionsTable)
          .where(and(
            eq(transactionsTable.user_id, historyUserId),
            eq(transactionsTable.type, "pool_contribution"),
            eq(transactionsTable.related_pool_ledger_id, ledgerId),
          ))
          .limit(1);

        if (existingHistory) {
          await tx
            .update(transactionsTable)
            .set({
              amount: grossAmount,
              description: `You contributed $${grossAmount.toFixed(2)} to the Community Pool`,
              related_financial_event_id: financialEvent?.id ?? null,
              metadata,
            })
            .where(eq(transactionsTable.id, existingHistory.id));
        } else {
          await tx.insert(transactionsTable).values({
            user_id: historyUserId,
            type: "pool_contribution",
            amount: grossAmount,
            description: `You contributed $${grossAmount.toFixed(2)} to the Community Pool`,
            related_pool_ledger_id: ledgerId,
            related_financial_event_id: financialEvent?.id ?? null,
            metadata,
          });
        }
      }
      return { recorded: true, alreadyRecorded: false, ledgerId };
    });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "23505") {
      return { recorded: false, alreadyRecorded: true, ledgerId: null };
    }
    throw err;
  }
}
