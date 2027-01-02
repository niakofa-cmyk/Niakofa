import { isFeatureEnabled } from "../lib/launch-flags";
import { Router } from "express";
import { distanceMiles, estimateEtaMinutes } from "../lib/geo.js";
import { db, usersTable, requestsTable, userSettingsTable, helperAvailabilityTable } from "@workspace/db";
import { requireAuth, requireApproved } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { eq, and, sql, inArray, ne } from "drizzle-orm";
import { GetOnlineHelpersQueryParams } from "@workspace/api-zod";
import { computeMatchScore } from "../lib/matching";
import { isProfileLookupHidden } from "../lib/profile-visibility";
import { fuzzHelperCoords, helperNearbyCandidateBounds } from "../lib/helper-tracking";
import { blockedUserIdsAgainst, isBlockedBetween } from "../lib/user-blocks";
import { getAccountLabels, getAccountLabelsForUsers } from "../lib/account-labels";

const router = Router();

router.get("/helpers/online", requireAuth, requireApproved, async (req, res) => {
  const params = GetOnlineHelpersQueryParams.safeParse({
    lat: req.query.lat ? parseFloat(req.query.lat as string) : undefined,
    lng: req.query.lng ? parseFloat(req.query.lng as string) : undefined,
    radius_miles: req.query.radius_miles ? parseFloat(req.query.radius_miles as string) : undefined,
  });

  // Optional language/heritage filter — e.g. ?language=sw,yo returns only helpers
  // whose helper_languages array contains at least one of the requested languages.
  const languageFilter: string[] | null = req.query.language
    ? String(req.query.language).split(",").map(l => l.trim().toLowerCase()).filter(Boolean)
    : null;

  const radius = (params.success && params.data.radius_miles) ? params.data.radius_miles : 10;
  const rawLat = params.success ? params.data.lat : undefined;
  const rawLng = params.success ? params.data.lng : undefined;
  // lat/lng of exactly 0 (equator / prime meridian) is a valid coordinate —
  // a `lat && lng` truthy check would silently treat it as "no location
  // given," skipping the bounding-box filter, distance calc, and radius
  // filter entirely and returning every opted-in helper globally with no
  // distance limit. Same bug class already fixed in navigation.ts (SOS
  // location string) and verification.ts (SOS lat/lng) this session.
  // Using a combined object (rather than a separate boolean flag) so
  // TypeScript actually narrows lat/lng to `number` inside `if (location)`
  // blocks below, instead of leaving them as `number | undefined`.
  const location = (rawLat != null && rawLng != null) ? { lat: rawLat, lng: rawLng } : null;

  // Only include helpers who've opted in via Settings — same
  // privacy_live_location preference enforced on the location-update route.
  // "Profile discoverable" (privacy_profile_visible) also applies here:
  // this list is exactly "searching for helpers", so a hidden profile must
  // not appear with name/avatar/live position just because live location
  // sharing is on.
  const optedInUserIds = await db
    .select({ user_id: userSettingsTable.user_id })
    .from(userSettingsTable)
    .where(
      and(
        eq(userSettingsTable.privacy_live_location, true),
        eq(userSettingsTable.privacy_profile_visible, true),
      ),
    );
  const optedInIdSet = optedInUserIds.map(r => r.user_id);
  if (optedInIdSet.length === 0) return res.json([]);

  // SQL bounding-box pre-filter — avoids full table scan
  const query = db.select().from(usersTable).$dynamic();
  // A suspended helper or one whose helper application was denied/revoked
  // must never show up as "available" on the map, even if their
  // helper_mode_active flag is still stale true from before the moderation
  // action. Enforce both gates at the query level so this can never regress
  // to relying solely on the moderation route flipping helper_mode_active.
  const conditions = [
    eq(usersTable.helper_mode_active, true),
    eq(usersTable.is_suspended, false),
    eq(usersTable.helper_status, "approved"),
    inArray(usersTable.id, optedInIdSet),
  ];
  if (location) {
    const bounds = helperNearbyCandidateBounds(location, radius);
    conditions.push(
      sql`${usersTable.lat} BETWEEN ${bounds.latitudeMin} AND ${bounds.latitudeMax}`,
    );
    if (bounds.longitudeMin !== undefined && bounds.longitudeMax !== undefined) {
      conditions.push(
        sql`${usersTable.lng} BETWEEN ${bounds.longitudeMin} AND ${bounds.longitudeMax}`,
      );
    }
  }
  const helpers = await query.where(and(...conditions));

  // A blocked pair must not see each other here either: this list carries
  // name, avatar, and fuzzed live position, and claim/join plus request
  // discovery already bar blocked pairs. Either block direction excludes
  // the helper; the caller themself stays (counterpart exemption). A
  // lookup failure throws, failing closed with no locations returned.
  const blockedHelperIds = await blockedUserIdsAgainst(
    helpers.map(h => h.id),
    [req.authenticatedUserId!],
  );
  const visibleHelpers = helpers.filter(h => !blockedHelperIds.has(h.id));

  // Account labels (spec 2027-01-02, slice C): helpers listed here are
  // acting in their helper role, so each row carries the same assembled
  // labels the helper's profile shows (Helper badge, plus any steward /
  // vendor / sponsor roles and Verified / Anchor markers they hold).
  const labelsByHelper = await getAccountLabelsForUsers(visibleHelpers.map(h => h.id));

  const result = visibleHelpers
    .filter(h => h.lat !== null && h.lng !== null)
    // Language/heritage filter: if ?language= is provided, only include helpers who speak
    // at least one of the requested languages. Uses the helper_languages text[] column.
    .filter(h => {
      if (!languageFilter || languageFilter.length === 0) return true;
      const langs = (h.helper_languages ?? []).map((l: string) => l.toLowerCase());
      return languageFilter.some(f => langs.includes(f));
    })
    .map(h => {
      const { lat: fLat, lng: fLng } = fuzzHelperCoords(h.lat!, h.lng!, h.id);
      const dist = location ? distanceMiles(location.lat, location.lng, fLat, fLng) : null;
      // Distance and ETA must use the same approximate point sent to clients.
      const eta_minutes = estimateEtaMinutes(dist);
      return {
        id: h.id,
        name: h.name,
        avatar_url: h.avatar_url,
        lat: fLat,
        lng: fLng,
        heading: h.heading,
        trust_score: isFeatureEnabled("REWARDS") ? h.trust_score : null,
        help_count: isFeatureEnabled("REWARDS") ? h.help_count : undefined,
        is_online: true,
        account_labels: labelsByHelper.get(h.id) ?? null,
        active_request_id: null,
        distance_miles: dist === null ? null : Math.round(dist * 10) / 10,
        eta_minutes,
        languages: h.helper_languages ?? [],
      };
    })
    .filter(h => location ? (h.distance_miles ?? 999) <= radius : true)
    // Trust-weighted sort: distance is primary, trust_score breaks ties
    .sort((a, b) => {
      const distDiff = (a.distance_miles ?? 999) - (b.distance_miles ?? 999);
      if (Math.abs(distDiff) > 0.1) return distDiff;
      return (b.trust_score ?? 0) - (a.trust_score ?? 0); // null (no effect) while rewards are off
    });

  return res.json(result);
});

// GET /helpers/:id — public helper profile (safe fields only; no PII)
// Used by request pages, recurring request cards, and the donor/thank-you flow
// to show who helped. Returns 404 when the user isn't a helper (helper_status!=approved).
router.get("/helpers/:id", requireAuth, async (req, res) => {
  const helperId = parseInt(req.params.id as string);
  if (isNaN(helperId)) return res.status(400).json({ error: "Invalid helper id" });

  const [helper] = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      avatar_url: usersTable.avatar_url,
      helper_bio: usersTable.helper_bio,
      helper_skills: usersTable.helper_skills,
      trust_score: usersTable.trust_score,
      help_count: usersTable.help_count,
      helper_mode_active: usersTable.helper_mode_active,
      helper_status: usersTable.helper_status,
      approval_status: usersTable.approval_status,
      is_suspended: usersTable.is_suspended,
      deletion_status: usersTable.deletion_status,
    })
    .from(usersTable)
    .where(eq(usersTable.id, helperId))
    .limit(1);

  if (!helper || helper.helper_status !== "approved") {
    return res.status(404).json({ error: "Helper not found" });
  }

  // Enforce the same profile-lookup guard as GET /users/:id/public: the
  // "Profile discoverable" toggle (owner/admin excepted) AND account
  // lifecycle — helper_status stays "approved" when an account is denied,
  // suspended/banned, or pending deletion, so without this a non-live
  // member's name/avatar/bio/online state still resolved here (same 404 as
  // a missing helper; self always resolves).
  if (
    await isProfileLookupHidden({
      target: helper,
      callerId: req.authenticatedUserId,
    })
  ) {
    return res.status(404).json({ error: "Helper not found" });
  }

  // Blocked pairs (either direction) must not resolve each other's helper
  // profile by id either — online helpers, People, and the public profile /
  // handle lookups already hide blocked pairs, but this route still returned
  // name, avatar, bio, skills, and online state. Same generic 404 as a
  // missing helper; the owner always resolves their own profile.
  const callerId = req.authenticatedUserId;
  if (callerId !== undefined && callerId !== helper.id && await isBlockedBetween(callerId, helper.id)) {
    return res.status(404).json({ error: "Helper not found" });
  }

  const showRewardMetrics = isFeatureEnabled("REWARDS") || req.authenticatedUserId === helper.id;
  return res.json({
    id: helper.id,
    name: helper.name,
    avatar_url: helper.avatar_url,
    // Account labels (spec 2027-01-02, slice C): request pages and the
    // thank-you flow read this profile in context — carry the same
    // assembled labels as GET /users/:id/public.
    account_labels: await getAccountLabels(helper.id),
    helper_bio: helper.helper_bio ?? null,
    helper_skills: helper.helper_skills ?? [],
    trust_score: showRewardMetrics ? helper.trust_score ?? 0 : null,
    help_count: showRewardMetrics ? (helper.help_count ?? 0) : undefined,
    is_online: helper.helper_mode_active,
  });
});

// Auto-assign nearest available helper to a request
// NOTE: despite the name, this endpoint only SUGGESTS the nearest helper —
// it never writes to the database. There is no actual auto-assignment
// happening here. If real auto-assignment is needed later, this is where
// a requestsTable.update(...) call would need to be added.
// Admin-only: no frontend caller exists for this route (grepped, none found);
// it was reachable by any authenticated user with just requireAuth, which
// could be used to enumerate which helpers are near a given request/location
// — a privacy leak with no legitimate non-admin use case.
router.post("/helpers/auto-assign/:requestId", requireAuth, requireAdmin(), async (req, res) => {
  const requestId = parseInt(req.params.requestId as string);
  if (isNaN(requestId)) return res.status(400).json({ error: "Invalid requestId" });

  const [request] = await db.select().from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);
  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.status !== "open") return res.status(409).json({ error: "Request is not open" });
  if (request.lat == null || request.lng == null) return res.status(400).json({ error: "Request has no location coordinates — cannot auto-assign" });

  // Configurable radius — default 10 mi, max 50 mi.
  // Larger defaults help sparse rural areas (rural Africa, tribal lands, Appalachia)
  // find helpers beyond the old hardcoded 5-mile cap.
  const rawRadius = parseFloat((req.query.radius_miles as string | undefined) ?? "10");
  const radius = Math.min(50, Math.max(1, isNaN(rawRadius) ? 10 : rawRadius));
  const latDelta = radius / 69;
  const lngDelta = radius / (69 * Math.cos(request.lat * Math.PI / 180));

  // Eligibility mirrors going online (users.ts helper-mode): approved and
  // not suspended. helper_mode_active alone is not enough — a helper
  // suspended after going online keeps the flag, and the requester must
  // never be suggested for their own request.
  const helpers = await db.select().from(usersTable).where(
    and(
      eq(usersTable.helper_mode_active, true),
      eq(usersTable.helper_status, "approved"),
      eq(usersTable.is_suspended, false),
      ne(usersTable.id, request.requester_id),
      sql`${usersTable.lat} BETWEEN ${request.lat - latDelta} AND ${request.lat + latDelta}`,
      sql`${usersTable.lng} BETWEEN ${request.lng - lngDelta} AND ${request.lng + lngDelta}`
    )
  );

  if (helpers.length === 0) return res.status(404).json({ error: "No helpers available nearby" });

  // Fetch availability windows for all candidate helpers in one query
  // Use null-checks, not truthy: lat/lng of 0 is valid at the equator/prime meridian
  const helperIds = helpers.filter(h => h.lat != null && h.lng != null).map(h => h.id);
  const allWindows = helperIds.length > 0
    ? await db.select().from(helperAvailabilityTable).where(inArray(helperAvailabilityTable.user_id, helperIds))
    : [];
  const windowsByHelper: Record<number, typeof allWindows> = {};
  for (const w of allWindows) {
    (windowsByHelper[w.user_id] ??= []).push(w);
  }

  // Dispatch signals (matching.ts): service radius from settings, current
  // active workload, and reliability from completed vs no-show history.
  // Previously none were passed, so trust/workload/reliability/local-first
  // never influenced the suggestion.
  const settingsRows = helperIds.length > 0
    ? await db.select({ user_id: userSettingsTable.user_id, service_radius_miles: userSettingsTable.service_radius_miles, timezone: userSettingsTable.availability_timezone })
        .from(userSettingsTable).where(inArray(userSettingsTable.user_id, helperIds))
    : [];
  const radiusByHelper = new Map(settingsRows.map(r => [r.user_id, r.service_radius_miles]));
  const timezoneByHelper = new Map(settingsRows.map(r => [r.user_id, r.timezone]));
  const workloadRows = helperIds.length > 0
    ? await db.select({ helper_id: requestsTable.helper_id, active: sql<number>`count(*)::int` })
        .from(requestsTable)
        .where(and(
          inArray(requestsTable.helper_id, helperIds),
          inArray(requestsTable.status, ["claimed", "en_route", "arrived"])
        ))
        .groupBy(requestsTable.helper_id)
    : [];
  const workloadByHelper = new Map(workloadRows.map(r => [r.helper_id, r.active]));

  const now = new Date();
  const scored = helpers
    .filter(h => h.lat != null && h.lng != null)
    .map(h => {
      const dist = distanceMiles(request.lat, request.lng, h.lat!, h.lng!);
      const history = (h.help_count ?? 0) + (h.no_show_count ?? 0);
      const { score, reasons } = computeMatchScore(
        { helper_skills: h.helper_skills, specialties: h.specialties },
        request.category,
        request.urgency,
        dist,
        windowsByHelper[h.id] ?? [],
        now,
        {
          trustScore: h.trust_score ?? undefined,
          activeWorkload: workloadByHelper.get(h.id) ?? 0,
          reliabilityRatio: history > 0 ? (h.help_count ?? 0) / history : undefined,
          serviceRadiusMiles: radiusByHelper.get(h.id),
          timeZone: timezoneByHelper.get(h.id),
        }
      );
      return { ...h, dist, score, reasons };
    })
    // Higher score wins; distance breaks ties among equal scores
    .sort((a, b) => b.score !== a.score ? b.score - a.score : a.dist - b.dist);

  const nearest = scored[0];
  if (!nearest) return res.status(404).json({ error: "No helpers with valid location" });

  return res.json({
    helper_id: nearest.id,
    helper_name: nearest.name,
    distance_miles: nearest.dist,
    eta_minutes: estimateEtaMinutes(nearest.dist),
    match_score: nearest.score,
    match_reasons: nearest.reasons,
  });
});

export default router;
