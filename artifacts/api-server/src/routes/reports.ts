import { Router } from "express";
import {
  db,
  reportsTable,
  requestsTable,
  usersTable,
  griotStoriesTable,
  communityStoriesTable,
  exchangeListingsTable,
  exchangeModerationReviewHistoryTable,
} from "@workspace/db";
import { eq, and, or, desc, sql, inArray, isNotNull, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { broadcast, disconnectUserSockets } from "../lib/ws-hub";
import { logger } from "../lib/logger";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { adminLimiter } from "../middlewares/rate-limit";
import { createMessageNotification } from "../lib/message-notifications";
import { CreateReportBody } from "../lib/report-validation";
import {
  SOS_ACK_ESCALATION_MINUTES,
  SOS_STEWARD_CLOSE_STATUSES,
  canCloseSos,
  canSeeSosReporterEmail,
  compareSosQueueRows,
  getSosQueueAccess,
  isSosInStewardPools,
  isSosOverdue,
  resolveSosPoolId,
  SOS_QUEUE_LIMIT,
  sosEscalationDueAt,
  sosQueueOrderBy,
} from "../lib/sos-queue";
import { viewerCanReadStory } from "./community-stories";

const router = Router();
const sellerUsersTable = alias(usersTable, "seller");
const requesterUsersTable = alias(usersTable, "requester");
const assigneeUsersTable = alias(usersTable, "assignee");

const AdminReviewBody = z.object({
  status: z.enum([
    "under_review",
    "resolved_dismissed",
    "resolved_warned",
    "resolved_banned",
  ]),
  // reviewed_by is derived from the authenticated user token — not client-supplied
  admin_notes: z.string().max(2000).optional(),
});

// ── POST /reports — file a new report ─────────────────────────────────────
router.post("/reports", requireAuth, async (req, res) => {
  const parsed = CreateReportBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body", details: parsed.error.issues });
  }

  const {
    reporter_id,
    reported_user_id,
    reported_request_id,
    reported_griot_story_id,
    reported_community_story_id,
    type,
    description,
  } = parsed.data;

  // Ensure reporter_id matches authenticated user (prevent filing as someone else)
  if (req.authenticatedUserId !== reporter_id) {
    return res.status(403).json({ error: "reporter_id must match your authenticated user" });
  }

  // Prevent self-report
  if (reported_user_id && reported_user_id === reporter_id) {
    return res.status(400).json({ error: "Cannot report yourself" });
  }
  if (reported_community_story_id) {
    const [story] = await db.select({
      id: communityStoriesTable.id,
      author_user_id: communityStoriesTable.author_user_id,
      hub_id: communityStoriesTable.hub_id,
      community_id: communityStoriesTable.community_id,
      audience: communityStoriesTable.audience,
      exchange_listing_id: communityStoriesTable.exchange_listing_id,
      status: communityStoriesTable.status,
      expires_at: communityStoriesTable.expires_at,
    }).from(communityStoriesTable)
      .where(eq(communityStoriesTable.id, reported_community_story_id))
      .limit(1);
    if (!story || story.status !== "published" || story.expires_at <= new Date()) {
      return res.status(404).json({ error: "Moment not found." });
    }
    if (story.author_user_id === reporter_id) return res.status(400).json({ error: "Cannot report your own Moment." });
    if (!(await viewerCanReadStory(reporter_id, story))) return res.status(404).json({ error: "Moment not found." });

    const [existingReport] = await db.select({ id: reportsTable.id })
      .from(reportsTable)
      .where(and(
        eq(reportsTable.reporter_id, reporter_id),
        eq(reportsTable.reported_community_story_id, reported_community_story_id),
      ))
      .limit(1);
    if (existingReport) return res.status(409).json({ error: "You have already reported this Moment." });
  }

  if (reported_request_id) {
    // A request report must target a real request the reporter does not own,
    // mirroring the Moment rules above: a report against a deleted or
    // never-existent request would sit in the steward queue unactionable,
    // and a duplicate from the same reporter adds noise, not signal.
    const [targetRequest] = await db.select({
      id: requestsTable.id,
      requester_id: requestsTable.requester_id,
    }).from(requestsTable)
      .where(eq(requestsTable.id, reported_request_id))
      .limit(1);
    if (!targetRequest) {
      return res.status(404).json({ error: "Request not found." });
    }
    if (targetRequest.requester_id === reporter_id) {
      return res.status(400).json({ error: "Cannot report your own request." });
    }

    const [existingReport] = await db.select({ id: reportsTable.id })
      .from(reportsTable)
      .where(and(
        eq(reportsTable.reporter_id, reporter_id),
        eq(reportsTable.reported_request_id, reported_request_id),
      ))
      .limit(1);
    if (existingReport) return res.status(409).json({ error: "You have already reported this request." });
  }

  if (reported_user_id) {
    // A user report must target a real user, mirroring the request and
    // Moment rules above: a report against a deleted or never-existent
    // user would sit in the steward queue unactionable, and a duplicate
    // from the same reporter adds noise, not signal. (Self-report is
    // already rejected above.)
    const [targetUser] = await db.select({
      id: usersTable.id,
    }).from(usersTable)
      .where(eq(usersTable.id, reported_user_id))
      .limit(1);
    if (!targetUser) {
      return res.status(404).json({ error: "User not found." });
    }

    const [existingReport] = await db.select({ id: reportsTable.id })
      .from(reportsTable)
      .where(and(
        eq(reportsTable.reporter_id, reporter_id),
        eq(reportsTable.reported_user_id, reported_user_id),
      ))
      .limit(1);
    if (existingReport) return res.status(409).json({ error: "You have already reported this user." });
  }

  // Rate-limit: max 5 reports per user per 24 hours
  const [recentCount] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(reportsTable)
    .where(
      and(
        eq(reportsTable.reporter_id, reporter_id),
        sql`${reportsTable.created_at} > NOW() - INTERVAL '24 hours'`
      )
    );
  if ((recentCount?.count ?? 0) >= 5) {
    return res.status(429).json({
      error: "You've submitted too many reports today. Please wait 24 hours before reporting again.",
    });
  }

  let report: typeof reportsTable.$inferSelect | undefined;
  try {
    [report] = await db
      .insert(reportsTable)
      .values({
        reporter_id,
        reported_user_id: reported_user_id ?? null,
        reported_request_id: reported_request_id ?? null,
        reported_griot_story_id: reported_griot_story_id ?? null,
        reported_community_story_id: reported_community_story_id ?? null,
        type,
        description,
        status: "pending",
      })
      .returning();
  } catch (error) {
    if (reported_community_story_id && (error as { code?: string })?.code === "23505") {
      return res.status(409).json({ error: "You have already reported this Moment." });
    }
    throw error;
  }
  if (!report) return res.status(500).json({ error: "Report could not be saved." });

  logger.info(
    { report_id: report.id, reporter_id, type, reported_user_id, reported_request_id, reported_griot_story_id, reported_community_story_id },
    "trust-safety: new report filed"
  );

  // Broadcast to admin clients so the queue updates in real-time
  broadcast({
    type: "new_report",
    payload: { id: report.id, type, status: "pending", created_at: report.created_at },
  });

  return res.status(201).json(report);
});

// ── GET /reports — admin: list all reports with optional status filter ─────
router.get("/reports", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const status = req.query.status as string | undefined;
  const validStatuses = ["pending", "under_review", "resolved_dismissed", "resolved_warned", "resolved_banned"];
  const validStatus = status && validStatuses.includes(status) ? status : undefined;

  const rows = await db
    .select()
    .from(reportsTable)
    .where(validStatus ? eq(reportsTable.status, validStatus as "pending" | "under_review" | "resolved_dismissed" | "resolved_warned" | "resolved_banned") : undefined)
    .orderBy(desc(reportsTable.created_at))
    .limit(200);

  const storyIds = [...new Set(rows.flatMap((row) => row.reported_community_story_id === null ? [] : [row.reported_community_story_id]))];
  const stories = storyIds.length ? await db.select({
    id: communityStoriesTable.id,
    caption: communityStoriesTable.caption,
    status: communityStoriesTable.status,
    author_name: usersTable.name,
  }).from(communityStoriesTable)
    .innerJoin(usersTable, eq(usersTable.id, communityStoriesTable.author_user_id))
    .where(inArray(communityStoriesTable.id, storyIds)) : [];
  const storyById = new Map(stories.map((story) => [story.id, story]));
  return res.json(rows.map((row) => {
    const story = row.reported_community_story_id === null ? undefined : storyById.get(row.reported_community_story_id);
    return {
      ...row,
      reported_community_story_caption: story?.caption ?? null,
      reported_community_story_author_name: story?.author_name ?? null,
      reported_community_story_status: story?.status ?? null,
    };
  }));
});

// ── GET /reports/griot-stories — admin: reports filed against Griot stories,
// enriched with story + author details so they can be moderated from a single
// dedicated queue instead of the generic reports list ────────────────────────
// NOTE: this must be registered BEFORE /reports/:id — otherwise Express
// matches "griot-stories" as the :id param and this route is unreachable.
router.get("/reports/griot-stories", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const status = req.query.status as string | undefined;
  const validStatuses = ["pending", "under_review", "resolved_dismissed", "resolved_warned", "resolved_banned"];
  const validStatus = status && validStatuses.includes(status) ? status : undefined;

  const rows = await db
    .select({
      id: reportsTable.id,
      reporter_id: reportsTable.reporter_id,
      reported_griot_story_id: reportsTable.reported_griot_story_id,
      type: reportsTable.type,
      description: reportsTable.description,
      status: reportsTable.status,
      admin_notes: reportsTable.admin_notes,
      reviewed_by: reportsTable.reviewed_by,
      reviewed_at: reportsTable.reviewed_at,
      created_at: reportsTable.created_at,
      reporter_name: usersTable.name,
      reporter_email: usersTable.email,
      story_title: griotStoriesTable.title,
      story_text_content: griotStoriesTable.text_content,
      story_status: griotStoriesTable.status,
      story_visibility: griotStoriesTable.visibility,
      story_diaspora_tag: griotStoriesTable.diaspora_tag,
      story_author_id: griotStoriesTable.author_id,
      story_created_at: griotStoriesTable.created_at,
    })
    .from(reportsTable)
    // leftJoin, not innerJoin: if the reported story was deleted after the report
    // was filed, an innerJoin would silently drop the report itself from this
    // admin queue — the report (and its reporter) must stay visible either way.
    .leftJoin(griotStoriesTable, and(
      eq(reportsTable.reported_griot_story_id, griotStoriesTable.id),
      isNull(griotStoriesTable.gratitude_post_id),
    ))
    .leftJoin(usersTable, eq(reportsTable.reporter_id, usersTable.id))
    .where(
      and(
        sql`${reportsTable.reported_griot_story_id} IS NOT NULL`,
        validStatus ? eq(reportsTable.status, validStatus as "pending" | "under_review" | "resolved_dismissed" | "resolved_warned" | "resolved_banned") : undefined,
      )
    )
    .orderBy(desc(reportsTable.created_at))
    .limit(200);

  // Enrich with story author names in a single follow-up query.
  // story_author_id can be null (data-loss fix: griot_stories.author_id is
  // now "set null" if the author's account was deleted) — filter those out
  // before the inArray lookup rather than querying with a null in the list.
  const authorIds = [...new Set(rows.map(r => r.story_author_id).filter((id): id is number => id != null))];
  const authors = authorIds.length
    ? await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(inArray(usersTable.id, authorIds))
    : [];
  const authorMap = new Map(authors.map(a => [a.id, a.name]));

  return res.json(rows.map(r => ({ ...r, story_author_name: r.story_author_id != null ? (authorMap.get(r.story_author_id) ?? null) : null })));
});

// ── GET /reports/exchange — admin: dedicated Exchange safety queue ───────────
// This remains separate from generic reports so moderators can see the listing
// lifecycle, current hold state, and the number of independent open reports.
router.get("/reports/exchange", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const status = req.query.status as string | undefined;
  const validStatuses = ["pending", "under_review", "resolved_dismissed", "resolved_warned", "resolved_banned"];
  const validStatus = status && validStatuses.includes(status) ? status : undefined;
  const rows = await db.select({
    id: reportsTable.id,
    reporter_id: reportsTable.reporter_id,
    reported_user_id: reportsTable.reported_user_id,
    reported_exchange_listing_id: reportsTable.reported_exchange_listing_id,
    type: reportsTable.type,
    description: reportsTable.description,
    status: reportsTable.status,
    admin_notes: reportsTable.admin_notes,
    reviewed_by: reportsTable.reviewed_by,
    reviewed_at: reportsTable.reviewed_at,
    created_at: reportsTable.created_at,
    updated_at: reportsTable.updated_at,
    reporter_name: usersTable.name,
    reporter_email: usersTable.email,
    seller_name: sellerUsersTable.name,
    listing_title: exchangeListingsTable.title,
    listing_description: exchangeListingsTable.description,
    listing_type: exchangeListingsTable.listing_type,
    resource_type: exchangeListingsTable.resource_type,
    listing_category: exchangeListingsTable.category,
    listing_status: exchangeListingsTable.status,
    listing_moderation_status: exchangeListingsTable.moderation_status,
    listing_moderation_reason: exchangeListingsTable.moderation_reason,
    listing_hold_at: exchangeListingsTable.moderation_hold_at,
    listing_hold_reason: exchangeListingsTable.moderation_hold_reason,
    open_report_count: sql<number>`(
      SELECT COUNT(*)::int FROM reports open_report
      WHERE open_report.reported_exchange_listing_id = ${reportsTable.reported_exchange_listing_id}
        AND open_report.status IN ('pending', 'under_review')
    )`,
  })
    .from(reportsTable)
    .innerJoin(exchangeListingsTable, eq(reportsTable.reported_exchange_listing_id, exchangeListingsTable.id))
    .leftJoin(usersTable, eq(reportsTable.reporter_id, usersTable.id))
    .innerJoin(sellerUsersTable, eq(sellerUsersTable.id, exchangeListingsTable.seller_id))
    .where(and(
      isNotNull(reportsTable.reported_exchange_listing_id),
      validStatus ? eq(reportsTable.status, validStatus as "pending" | "under_review" | "resolved_dismissed" | "resolved_warned" | "resolved_banned") : undefined,
    ))
    .orderBy(desc(reportsTable.created_at))
    .limit(200);
  return res.json(rows);
});

// ── GET /reports/requests — admin: dedicated help-request safety queue ──────
// Request reports escalate onto the request itself at review time (hold on
// under_review, removal on resolved_banned), so stewards need the request's
// lifecycle + moderation state in the queue row itself — the generic
// /reports list carries none of it, unlike the Exchange queue above.
// NOTE: this must be registered BEFORE /reports/:id — otherwise Express
// matches "requests" as the :id param and this route is unreachable.
router.get("/reports/requests", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const status = req.query.status as string | undefined;
  const validStatuses = ["pending", "under_review", "resolved_dismissed", "resolved_warned", "resolved_banned"];
  const validStatus = status && validStatuses.includes(status) ? status : undefined;
  // "open" is the steward queue: pending plus held (under_review) reports.
  // Filtering open to pending alone made a held report vanish from the
  // default queue on reload, so it could not be finished from there.
  const statusFilter = status === "open"
    ? inArray(reportsTable.status, ["pending", "under_review"])
    : validStatus
      ? eq(reportsTable.status, validStatus as "pending" | "under_review" | "resolved_dismissed" | "resolved_warned" | "resolved_banned")
      : undefined;
  const rows = await db.select({
    id: reportsTable.id,
    reporter_id: reportsTable.reporter_id,
    reported_user_id: reportsTable.reported_user_id,
    reported_request_id: reportsTable.reported_request_id,
    type: reportsTable.type,
    description: reportsTable.description,
    status: reportsTable.status,
    admin_notes: reportsTable.admin_notes,
    reviewed_by: reportsTable.reviewed_by,
    reviewed_at: reportsTable.reviewed_at,
    created_at: reportsTable.created_at,
    updated_at: reportsTable.updated_at,
    reporter_name: usersTable.name,
    reporter_email: usersTable.email,
    requester_name: requesterUsersTable.name,
    request_title: requestsTable.title,
    request_description: requestsTable.description,
    request_category: requestsTable.category,
    request_urgency: requestsTable.urgency,
    request_status: requestsTable.status,
    request_moderation_status: requestsTable.moderation_status,
    request_moderation_reason: requestsTable.moderation_reason,
    open_report_count: sql<number>`(
      SELECT COUNT(*)::int FROM reports open_report
      WHERE open_report.reported_request_id = ${reportsTable.reported_request_id}
        AND open_report.status IN ('pending', 'under_review')
    )`,
  })
    .from(reportsTable)
    // leftJoin, not innerJoin: a report must stay visible in the steward
    // queue even if its request row is ever removed, the same rule the
    // Griot queue above follows.
    .leftJoin(requestsTable, eq(reportsTable.reported_request_id, requestsTable.id))
    .leftJoin(usersTable, eq(reportsTable.reporter_id, usersTable.id))
    .leftJoin(requesterUsersTable, eq(requesterUsersTable.id, requestsTable.requester_id))
    .where(and(
      isNotNull(reportsTable.reported_request_id),
      statusFilter,
    ))
    .orderBy(desc(reportsTable.created_at))
    .limit(200);
  return res.json(rows);
});

// ── GET /reports/sos — steward SOS-first queue ─────────────────────────────
// Slice 1(b)-i (owner SOS queue design rule, 2027-01-02 08:23 CT): the
// ordering is AUTOMATIC — SOS class only, oldest unhandled first, then
// claimed oldest first, then resolved newest first (compareSosQueueRows
// in lib/sos-queue.ts) — never appointed by a steward. Access is admin
// OR an active pool-scoped steward grant (getSosQueueAccess); the
// generic /reports list stays admin-only and unchanged. The response
// always carries the unhandled-SOS count so every surface can show it.
// NOTE: registered BEFORE /reports/:id, or Express swallows "sos".
router.get("/reports/sos", requireAuth, adminLimiter, async (req, res) => {
  const access = await getSosQueueAccess(req.authenticatedUserId!);
  if (!access.isAdmin && !access.isSteward) {
    return res.status(403).json({ error: "Steward or admin access required" });
  }
  const status = req.query.status as string | undefined;
  const statusFilter = status === "all"
    ? undefined
    : inArray(reportsTable.status, ["pending", "under_review"] as const);
  // Pool scoping (1(b)-i-fix, steward visibility ruling 2027-01-02):
  // a steward sees ONLY their own pools' SOS. The SOS pool resolves
  // through the reported request's requester community, or — for a
  // panic-button SOS with no request — the reporter's community.
  // Admins are unscoped. Unresolvable pools match no steward.
  const scopeFilter = access.isAdmin
    ? undefined
    : or(
        inArray(requesterUsersTable.community_id, access.stewardPoolIds),
        and(
          isNull(reportsTable.reported_request_id),
          inArray(usersTable.community_id, access.stewardPoolIds),
        ),
      );

  const rows = await db.select({
    id: reportsTable.id,
    reporter_id: reportsTable.reporter_id,
    reported_user_id: reportsTable.reported_user_id,
    reported_request_id: reportsTable.reported_request_id,
    type: reportsTable.type,
    description: reportsTable.description,
    status: reportsTable.status,
    admin_notes: reportsTable.admin_notes,
    reviewed_by: reportsTable.reviewed_by,
    reviewed_at: reportsTable.reviewed_at,
    assigned_to: reportsTable.assigned_to,
    assigned_at: reportsTable.assigned_at,
    escalated_at: reportsTable.escalated_at,
    created_at: reportsTable.created_at,
    updated_at: reportsTable.updated_at,
    reporter_name: usersTable.name,
    reporter_email: usersTable.email,
    reporter_community_id: usersTable.community_id,
    assignee_name: assigneeUsersTable.name,
    request_title: requestsTable.title,
    request_status: requestsTable.status,
    requester_name: requesterUsersTable.name,
    requester_community_id: requesterUsersTable.community_id,
  })
    .from(reportsTable)
    // leftJoins, same rule as the other steward queues: an SOS stays
    // visible even if its request row or reporter row is ever removed.
    .leftJoin(requestsTable, eq(reportsTable.reported_request_id, requestsTable.id))
    .leftJoin(usersTable, eq(reportsTable.reporter_id, usersTable.id))
    .leftJoin(requesterUsersTable, eq(requesterUsersTable.id, requestsTable.requester_id))
    .leftJoin(assigneeUsersTable, eq(assigneeUsersTable.id, reportsTable.assigned_to))
    .where(and(eq(reportsTable.type, "sos"), statusFilter, scopeFilter))
    // Order in SQL BEFORE the limit (sosQueueOrderBy encodes
    // compareSosQueueRows): limiting first would let an arbitrary
    // 200 rows crowd out the oldest unhandled SOS.
    .orderBy(...sosQueueOrderBy())
    .limit(SOS_QUEUE_LIMIT);

  const [unhandled] = await db.select({ count: sql<number>`COUNT(*)::int` })
    .from(reportsTable)
    .leftJoin(requestsTable, eq(reportsTable.reported_request_id, requestsTable.id))
    .leftJoin(usersTable, eq(reportsTable.reporter_id, usersTable.id))
    .leftJoin(requesterUsersTable, eq(requesterUsersTable.id, requestsTable.requester_id))
    .where(and(eq(reportsTable.type, "sos"), eq(reportsTable.status, "pending"), scopeFilter));

  const now = new Date();
  const viewerId = req.authenticatedUserId!;
  const sorted = [...rows].sort(compareSosQueueRows);
  return res.json({
    unhandled_count: unhandled?.count ?? 0,
    escalation_threshold_minutes: SOS_ACK_ESCALATION_MINUTES,
    reports: sorted.map((row) => {
      const { reporter_community_id, requester_community_id, ...rest } = row;
      return {
        ...rest,
        pool_id: resolveSosPoolId({ requester_community_id, reporter_community_id }),
        // Email withheld until this viewer has claimed the item
        // (admin exempt); name + notes stay visible for triage.
        reporter_email: canSeeSosReporterEmail({
          isAdmin: access.isAdmin,
          assigned_to: row.assigned_to,
          viewerId,
        })
          ? row.reporter_email
          : null,
        escalation_due_at: sosEscalationDueAt(row).toISOString(),
        overdue: isSosOverdue(row, now),
        escalated: row.escalated_at != null,
      };
    }),
  });
});

// ── POST /reports/sos/:id/claim — claim an SOS (assignee = ownership) ─────
// The steward's one ordering-relevant manual act. Compare-and-set: the
// claim only lands while the SOS is open and unassigned (or already
// assigned to the caller, making a retry idempotent), so two stewards
// can never both own the same SOS. Claiming moves pending →
// under_review, which is the acknowledgement the escalation sweep
// waits for.
router.post("/reports/sos/:id/claim", requireAuth, adminLimiter, async (req, res) => {
  const access = await getSosQueueAccess(req.authenticatedUserId!);
  if (!access.isAdmin && !access.isSteward) {
    return res.status(403).json({ error: "Steward or admin access required" });
  }
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const callerId = req.authenticatedUserId!;
  const now = new Date();

  // Pool check (1(b)-i-fix): a steward may claim only their own
  // pools' SOS. Out-of-scope reads as not-found so the endpoint does
  // not confirm that another pool's SOS exists.
  if (!access.isAdmin) {
    const [target] = await db
      .select({
        type: reportsTable.type,
        requester_community_id: requesterUsersTable.community_id,
        reporter_community_id: usersTable.community_id,
      })
      .from(reportsTable)
      .leftJoin(requestsTable, eq(reportsTable.reported_request_id, requestsTable.id))
      .leftJoin(usersTable, eq(reportsTable.reporter_id, usersTable.id))
      .leftJoin(requesterUsersTable, eq(requesterUsersTable.id, requestsTable.requester_id))
      .where(eq(reportsTable.id, id))
      .limit(1);
    if (!target || target.type !== "sos") return res.status(404).json({ error: "SOS report not found" });
    if (!isSosInStewardPools(resolveSosPoolId(target), access.stewardPoolIds)) {
      return res.status(404).json({ error: "SOS report not found" });
    }
  }

  const [claimed] = await db
    .update(reportsTable)
    .set({ assigned_to: callerId, assigned_at: now, status: "under_review", updated_at: now })
    .where(and(
      eq(reportsTable.id, id),
      eq(reportsTable.type, "sos"),
      inArray(reportsTable.status, ["pending", "under_review"] as const),
      or(isNull(reportsTable.assigned_to), eq(reportsTable.assigned_to, callerId)),
    ))
    .returning();
  if (claimed) return res.json(claimed);

  const [existing] = await db.select({
    id: reportsTable.id,
    type: reportsTable.type,
    status: reportsTable.status,
    assigned_to: reportsTable.assigned_to,
  }).from(reportsTable).where(eq(reportsTable.id, id)).limit(1);
  if (!existing || existing.type !== "sos") return res.status(404).json({ error: "SOS report not found" });
  if (existing.status !== "pending" && existing.status !== "under_review") {
    return res.status(409).json({ error: "This SOS is already resolved.", status: existing.status });
  }
  return res.status(409).json({ error: "This SOS is already claimed by another steward.", assigned_to: existing.assigned_to });
});

const SosCloseBody = z.object({
  status: z.enum(SOS_STEWARD_CLOSE_STATUSES),
  // reviewed_by is derived from the authenticated user token — not client-supplied
  admin_notes: z.string().max(2000).optional(),
});

// ── POST /reports/sos/:id/close — close an SOS you own ────────────────────
// Slice 1(b)-ii: closing an SOS no longer requires the admin-only
// review endpoint. The steward who CLAIMED an SOS (assignee =
// response ownership) closes it with resolved_dismissed or
// resolved_warned; resolved_banned stays admin-only under the
// enforcement ladder. Admins may close any SOS here too (parity with
// the review endpoint). Pool scoping matches claim: an out-of-pool
// SOS reads as not-found for a steward. The close is a
// compare-and-set on (open status AND caller is the assignee), so a
// steward can never close another steward's claim or a resolved SOS.
router.post("/reports/sos/:id/close", requireAuth, adminLimiter, async (req, res) => {
  const access = await getSosQueueAccess(req.authenticatedUserId!);
  if (!access.isAdmin && !access.isSteward) {
    return res.status(403).json({ error: "Steward or admin access required" });
  }
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const parsed = SosCloseBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body", details: parsed.error.issues });
  }
  const callerId = req.authenticatedUserId!;
  const now = new Date();

  // Pool check (same rule as claim): a steward may close only their
  // own pools' SOS. Out-of-scope reads as not-found.
  if (!access.isAdmin) {
    const [target] = await db
      .select({
        type: reportsTable.type,
        requester_community_id: requesterUsersTable.community_id,
        reporter_community_id: usersTable.community_id,
      })
      .from(reportsTable)
      .leftJoin(requestsTable, eq(reportsTable.reported_request_id, requestsTable.id))
      .leftJoin(usersTable, eq(reportsTable.reporter_id, usersTable.id))
      .leftJoin(requesterUsersTable, eq(requesterUsersTable.id, requestsTable.requester_id))
      .where(eq(reportsTable.id, id))
      .limit(1);
    if (!target || target.type !== "sos") return res.status(404).json({ error: "SOS report not found" });
    if (!isSosInStewardPools(resolveSosPoolId(target), access.stewardPoolIds)) {
      return res.status(404).json({ error: "SOS report not found" });
    }
  }

  const [closed] = await db
    .update(reportsTable)
    .set({
      status: parsed.data.status,
      ...(parsed.data.admin_notes !== undefined ? { admin_notes: parsed.data.admin_notes } : {}),
      reviewed_by: callerId,
      reviewed_at: now,
      updated_at: now,
    })
    .where(and(
      eq(reportsTable.id, id),
      eq(reportsTable.type, "sos"),
      inArray(reportsTable.status, ["pending", "under_review"] as const),
      // Admins close any open SOS; a steward closes only their own claim.
      access.isAdmin ? undefined : eq(reportsTable.assigned_to, callerId),
    ))
    .returning();
  if (closed) return res.json(closed);

  const [existing] = await db.select({
    id: reportsTable.id,
    type: reportsTable.type,
    status: reportsTable.status,
    assigned_to: reportsTable.assigned_to,
  }).from(reportsTable).where(eq(reportsTable.id, id)).limit(1);
  if (!existing || existing.type !== "sos") return res.status(404).json({ error: "SOS report not found" });
  if (existing.status !== "pending" && existing.status !== "under_review") {
    return res.status(409).json({ error: "This SOS is already resolved.", status: existing.status });
  }
  if (!canCloseSos({ isAdmin: access.isAdmin, assigned_to: existing.assigned_to, viewerId: callerId })) {
    return res.status(409).json({
      error: existing.assigned_to == null
        ? "Claim this SOS before closing it — the steward who owns the response closes it."
        : "This SOS is claimed by another steward, who owns closing it.",
      assigned_to: existing.assigned_to,
    });
  }
  return res.status(409).json({ error: "This SOS could not be closed.", status: existing.status });
});

// ── GET /reports/:id — admin: get a single report ─────────────────────────
router.get("/reports/:id", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const [report] = await db
    .select()
    .from(reportsTable)
    .where(eq(reportsTable.id, id))
    .limit(1);

  if (!report) return res.status(404).json({ error: "Report not found" });

  // Enrich with reporter name for admin UI
  const [reporter] = await db
    .select({ name: usersTable.name, email: usersTable.email })
    .from(usersTable)
    .where(eq(usersTable.id, report.reporter_id))
    .limit(1);

  let reportedUserName: string | null = null;
  if (report.reported_user_id) {
    const [u] = await db
      .select({ name: usersTable.name })
      .from(usersTable)
      .where(eq(usersTable.id, report.reported_user_id))
      .limit(1);
    reportedUserName = u?.name ?? null;
  }
  let reportedCommunityStory: { caption: string | null; status: string; author_name: string } | null = null;
  if (report.reported_community_story_id) {
    const [story] = await db.select({
      caption: communityStoriesTable.caption,
      status: communityStoriesTable.status,
      author_name: usersTable.name,
    }).from(communityStoriesTable)
      .innerJoin(usersTable, eq(usersTable.id, communityStoriesTable.author_user_id))
      .where(eq(communityStoriesTable.id, report.reported_community_story_id))
      .limit(1);
    reportedCommunityStory = story ?? null;
  }

  return res.json({
    ...report,
    reporter_name: reporter?.name ?? null,
    reporter_email: reporter?.email ?? null,
    reported_user_name: reportedUserName,
    reported_community_story_caption: reportedCommunityStory?.caption ?? null,
    reported_community_story_author_name: reportedCommunityStory?.author_name ?? null,
    reported_community_story_status: reportedCommunityStory?.status ?? null,
  });
});

// ── PATCH /reports/:id/review — admin: update report status + notes ───────
router.patch("/reports/:id/review", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const parsed = AdminReviewBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body", details: parsed.error.issues });
  }

  const { status, admin_notes } = parsed.data;
  // reviewed_by comes from the verified auth token — never from the client body
  const reviewed_by = req.authenticatedUserId!;

  const [updated] = await db
    .update(reportsTable)
    .set({
      status,
      admin_notes: admin_notes ?? null,
      reviewed_by,
      reviewed_at: new Date(),
      updated_at: new Date(),
    })
    .where(eq(reportsTable.id, id))
    .returning();

  if (!updated) return res.status(404).json({ error: "Report not found" });

  // Exchange reports use a separate, durable moderation lifecycle. Raw report
  // counts never delete a post or suspend an account; only this authenticated
  // moderator action changes the listing and can contribute to repeat-violation
  // enforcement.
  if (updated.reported_exchange_listing_id) {
    const listingId = updated.reported_exchange_listing_id;
    const [listing] = await db.select({
      id: exchangeListingsTable.id,
      seller_id: exchangeListingsTable.seller_id,
      title: exchangeListingsTable.title,
      status: exchangeListingsTable.status,
      moderation_status: exchangeListingsTable.moderation_status,
    }).from(exchangeListingsTable).where(eq(exchangeListingsTable.id, listingId)).limit(1);

    if (listing) {
      const openReports = await db.select({ count: sql<number>`COUNT(*)::int` })
        .from(reportsTable)
        .where(and(
          eq(reportsTable.reported_exchange_listing_id, listingId),
          sql`${reportsTable.status} IN ('pending', 'under_review')`,
        ));
      const hasOpenReports = (openReports[0]?.count ?? 0) > 0;
      let nextModerationStatus = listing.moderation_status;
      let action = "reviewed";
      let listingStatus: string | undefined;
      let moderationReason: string | null | undefined;
      let holdAt: Date | null | undefined;
      let holdReason: string | null | undefined;

      if (status === "under_review") {
        nextModerationStatus = "held";
        action = "temporary_hold";
        moderationReason = "temporary_hold_for_moderator_review";
        holdAt = new Date();
        holdReason = "A moderator is reviewing an Exchange safety report.";
      } else if (status === "resolved_dismissed") {
        action = "dismissed";
        if (!hasOpenReports) {
          nextModerationStatus = "approved";
          moderationReason = null;
          holdAt = null;
          holdReason = null;
        }
      } else if (status === "resolved_warned") {
        action = "confirmed_warning";
        if (!hasOpenReports) {
          nextModerationStatus = "approved";
          moderationReason = null;
          holdAt = null;
          holdReason = null;
        } else {
          nextModerationStatus = "held";
          moderationReason = "additional_open_reports_require_review";
          holdAt = new Date();
          holdReason = "Additional reports remain open after a moderator warning.";
        }
      } else if (status === "resolved_banned") {
        action = "confirmed_violation";
        nextModerationStatus = "rejected";
        moderationReason = "confirmed_exchange_safety_violation";
        holdAt = new Date();
        holdReason = "Removed from public Exchange after moderator-confirmed violation.";
        // Keep reserved/completed coordination records intact. A listing with
        // no active handoff can be withdrawn from discovery without erasing
        // its historical row or pickup records.
        if (listing.status === "active") listingStatus = "withdrawn";
      }

      await db.transaction(async (tx) => {
        const listingUpdates: Record<string, unknown> = {
          moderation_status: nextModerationStatus,
          moderation_reason: moderationReason,
          moderation_reviewed_by: reviewed_by,
          moderation_reviewed_at: new Date(),
          moderation_hold_at: holdAt,
          moderation_hold_reason: holdReason,
        };
        if (listingStatus) {
          listingUpdates.status = listingStatus;
          listingUpdates.updated_at = new Date();
        }
        await tx.update(exchangeListingsTable)
          .set(listingUpdates as Partial<typeof exchangeListingsTable.$inferInsert>)
          .where(eq(exchangeListingsTable.id, listingId));
        await tx.insert(exchangeModerationReviewHistoryTable).values({
          report_id: updated.id,
          listing_id: listingId,
          moderator_id: reviewed_by,
          action,
          previous_moderation_status: listing.moderation_status,
          next_moderation_status: nextModerationStatus,
          notes: admin_notes ?? null,
        });
      });

      if (status === "resolved_banned") {
        const [confirmed] = await db.select({ count: sql<number>`COUNT(*)::int` })
          .from(reportsTable)
          .where(and(
            eq(reportsTable.reported_user_id, listing.seller_id),
            eq(reportsTable.status, "resolved_banned"),
            isNotNull(reportsTable.reported_exchange_listing_id),
          ));
        // Three moderator-confirmed Exchange violations suspend the account
        // through Niakofa's existing auth gate. Reports alone never count.
        if ((confirmed?.count ?? 0) >= 3) {
          await db.update(usersTable).set({
            is_suspended: true,
            suspended_at: new Date(),
            suspended_reason: "Three moderator-confirmed Exchange safety violations",
            helper_mode_active: false,
            token_version: sql`${usersTable.token_version} + 1`,
          }).where(eq(usersTable.id, listing.seller_id));
          disconnectUserSockets(listing.seller_id, "Account suspended");
        }
      }

      const notice = status === "resolved_dismissed"
        ? "The safety team reviewed your Exchange post and dismissed the report."
        : status === "resolved_warned"
          ? "The safety team reviewed your Exchange post. Please keep Exchange non-commercial and safe for neighbors."
          : status === "resolved_banned"
            ? "The safety team removed your Exchange post after confirming a community safety violation."
            : "Your Exchange post is temporarily on hold while the safety team reviews it.";
      void createMessageNotification({
        userId: listing.seller_id,
        type: "exchange",
        title: "Exchange safety review update",
        body: notice,
        actionUrl: "/community?tab=exchange&mine=true",
        metadata: { exchange_listing_id: listingId, report_id: updated.id, action },
      }).catch((error) => {
        logger.warn(
          { reportId: updated.id, errorName: error instanceof Error ? error.name : typeof error },
          "reports: post-action notification failed",
        );
      });
    }
  }

  // Request reports escalate onto the request itself (§11 item 2.5
  // incident-escalation basics). Before this, reviewing a request report
  // changed only the report row: a confirmed unsafe request stayed live
  // and claimable, unlike Griot stories, Moments, and Exchange listings,
  // whose review actions pull the reported content out of circulation.
  // The request moderation states do the work — helper-facing lists only
  // serve moderation_status = 'approved', so 'held' hides the request
  // without touching its lifecycle, and the flagged-requests queue
  // (/admin/requests/flagged) picks held rows up for the final call.
  if (updated.reported_request_id) {
    const requestId = updated.reported_request_id;
    const [target] = await db.select({
      id: requestsTable.id,
      requester_id: requestsTable.requester_id,
      status: requestsTable.status,
      moderation_status: requestsTable.moderation_status,
      moderation_reason: requestsTable.moderation_reason,
    }).from(requestsTable).where(eq(requestsTable.id, requestId)).limit(1);

    if (target) {
      // Only pre-claim requests are escalated automatically. A claimed or
      // completed request is never silently held or cancelled from a
      // report review — that would break the lifecycle the same way the
      // flagged-requests moderate endpoint refuses to cancel them.
      const preClaim = ["open", "pending_owner_approval", "pending_payment"].includes(target.status);
      let notice: string | null = null;
      let escalation = "none";

      if (status === "under_review" && preClaim && target.moderation_status === "approved") {
        await db.update(requestsTable)
          .set({ moderation_status: "held", moderation_reason: "report_under_review", updated_at: new Date() })
          .where(eq(requestsTable.id, requestId));
        escalation = "held_for_review";
        notice = "Your help request is temporarily on hold while the safety team reviews a report about it.";
      } else if (status === "resolved_banned" && preClaim) {
        await db.update(requestsTable)
          .set({
            moderation_status: "rejected",
            moderation_reason: "report_upheld_safety_violation",
            status: "cancelled",
            cancelled_at: new Date(),
            updated_at: new Date(),
          })
          .where(eq(requestsTable.id, requestId));
        escalation = "removed";
        notice = "The safety team removed your help request after confirming a community safety violation.";

        // The action has been taken, so any other still-open reports
        // against the same request should not linger in the queue.
        const autoClosed = await db.update(reportsTable)
          .set({
            status: "resolved_dismissed",
            admin_notes: `Auto-dismissed: request already removed via report #${id}`,
            reviewed_by,
            reviewed_at: new Date(),
            updated_at: new Date(),
          })
          .where(and(
            eq(reportsTable.reported_request_id, requestId),
            sql`${reportsTable.status} IN ('pending', 'under_review')`,
            sql`${reportsTable.id} != ${id}`,
          ))
          .returning({ id: reportsTable.id });
        for (const otherReport of autoClosed) {
          broadcast({
            type: "report_reviewed",
            payload: { id: otherReport.id, status: "resolved_dismissed", reviewed_by },
          });
        }
        if (autoClosed.length > 0) {
          logger.info(
            { report_id: id, request_id: requestId, auto_closed_reports: autoClosed.length },
            "trust-safety: auto-dismissed duplicate open reports against removed request"
          );
        }
      } else if (
        (status === "resolved_dismissed" || status === "resolved_warned") &&
        target.moderation_status === "held" &&
        target.moderation_reason === "report_under_review"
      ) {
        // Restore a request this review flow held, but only once no other
        // report on it is still open — another open report keeps the hold.
        const [openReports] = await db.select({ count: sql<number>`COUNT(*)::int` })
          .from(reportsTable)
          .where(and(
            eq(reportsTable.reported_request_id, requestId),
            sql`${reportsTable.status} IN ('pending', 'under_review')`,
          ));
        if ((openReports?.count ?? 0) === 0) {
          await db.update(requestsTable)
            .set({ moderation_status: "approved", moderation_reason: null, updated_at: new Date() })
            .where(eq(requestsTable.id, requestId));
          escalation = "hold_released";
          notice = status === "resolved_warned"
            ? "The safety team reviewed a report about your help request. It is live again — please keep requests safe and accurate for neighbors."
            : "The safety team reviewed a report about your help request and dismissed it. Your request is live again.";
        }
      }

      if (escalation !== "none") {
        logger.info(
          { report_id: id, request_id: requestId, escalation },
          "trust-safety: request report escalation applied"
        );
      }
      if (notice) {
        void createMessageNotification({
          userId: target.requester_id,
          type: "system",
          title: "Request safety review update",
          body: notice,
          actionUrl: `/request/${requestId}/view`,
          metadata: { request_id: requestId, report_id: updated.id, action: escalation },
        }).catch((error) => {
          logger.warn(
            { reportId: updated.id, errorName: error instanceof Error ? error.name : typeof error },
            "reports: request escalation notification failed",
          );
        });
      }
    }
  }

  // If a griot story report is upheld (resolved_banned), pull the story back
  // out of public view immediately — do not leave it live while banned.
  if (updated.reported_griot_story_id && status === "resolved_banned") {
    await db
      .update(griotStoriesTable)
      .set({ status: "pending_review", updated_at: new Date() })
      .where(eq(griotStoriesTable.id, updated.reported_griot_story_id));
    logger.info(
      { report_id: id, story_id: updated.reported_griot_story_id },
      "trust-safety: griot story pulled from public view after upheld report"
    );

    // Auto-dismiss any other still-open reports against the same story —
    // the action has already been taken (story removed), so duplicate
    // reports shouldn't linger in the pending queue awaiting separate review.
    const autoClosed = await db
      .update(reportsTable)
      .set({
        status: "resolved_dismissed",
        admin_notes: `Auto-dismissed: story already removed via report #${id}`,
        reviewed_by,
        reviewed_at: new Date(),
        updated_at: new Date(),
      })
      .where(
        and(
          eq(reportsTable.reported_griot_story_id, updated.reported_griot_story_id),
          sql`${reportsTable.status} IN ('pending', 'under_review')`,
          sql`${reportsTable.id} != ${id}`,
        )
      )
      .returning({ id: reportsTable.id });

    if (autoClosed.length > 0) {
      logger.info(
        { report_id: id, story_id: updated.reported_griot_story_id, auto_closed_ids: autoClosed.map(r => r.id) },
        "trust-safety: auto-dismissed duplicate open reports against banned story"
      );
      for (const r of autoClosed) {
        broadcast({
          type: "report_reviewed",
          payload: { id: r.id, status: "resolved_dismissed", reviewed_by },
        });
      }
    }
  }

  if (updated.reported_community_story_id && status === "resolved_banned") {
    const storyId = updated.reported_community_story_id;
    const removedAt = new Date();
    await db.update(communityStoriesTable)
      .set({ status: "removed", expires_at: removedAt })
      .where(eq(communityStoriesTable.id, storyId));
    const autoClosed = await db.update(reportsTable)
      .set({
        status: "resolved_dismissed",
        admin_notes: `Auto-dismissed: Moment already removed via report #${id}`,
        reviewed_by,
        reviewed_at: new Date(),
        updated_at: new Date(),
      })
      .where(and(
        eq(reportsTable.reported_community_story_id, storyId),
        sql`${reportsTable.status} IN ('pending', 'under_review')`,
        sql`${reportsTable.id} != ${id}`,
      ))
      .returning({ id: reportsTable.id });
    for (const otherReport of autoClosed) {
      broadcast({
        type: "report_reviewed",
        payload: { id: otherReport.id, status: "resolved_dismissed", reviewed_by },
      });
    }
    logger.info(
      { report_id: id, story_id: storyId, auto_closed_reports: autoClosed.length },
      "trust-safety: Moment removed after upheld report"
    );
  }

  logger.info(
    { report_id: id, status, reviewed_by },
    "trust-safety: report reviewed"
  );

  broadcast({
    type: "report_reviewed",
    payload: { id, status, reviewed_by },
  });

  return res.json(updated);
});

// ── GET /users/:id/reports — admin: get all reports filed by or against a user
router.get("/users/:id/reports", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const userId = parseInt(String(req.params.id));
  if (isNaN(userId)) return res.status(400).json({ error: "Invalid id" });

  const filed = await db
    .select()
    .from(reportsTable)
    .where(eq(reportsTable.reporter_id, userId))
    .orderBy(desc(reportsTable.created_at))
    .limit(50);

  return res.json(filed);
});

export default router;
