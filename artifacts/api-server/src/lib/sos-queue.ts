import { and, eq, isNull, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { db, reportsTable, userRolesTable, usersTable } from "@workspace/db";
import { broadcast } from "./ws-hub";
import { logger } from "./logger";

/**
 * Steward SOS-first queue — slice 1(b)-i (owner-approved queue order
 * 2027-01-02; SOS queue design rule, owner 2027-01-02 08:23 CT).
 *
 * The ordering is AUTOMATIC, by construction, never appointed by a
 * steward: SOS reports form the top severity class; inside the class
 * the oldest UNHANDLED SOS comes first (an SOS nobody has claimed is
 * the one waiting longest), then claimed/in-review SOS oldest first,
 * then resolved SOS newest first. A steward's only manual acts are
 * claiming (assignee = response ownership, so an SOS is never
 * double-worked or assumed handled), working, and closing.
 *
 * Escalation is automatic too: an SOS still unclaimed
 * SOS_ACK_ESCALATION_MINUTES after it was raised is escalated exactly
 * once — reports.escalated_at is the durable claim — and re-alerted on
 * the admin-only safety_sos broadcast channel (the widening step: the
 * alert repeats to every connected admin/steward surface instead of
 * only the original trigger broadcast).
 *
 * SOS copy stays 911-first and supplemental everywhere; this queue is
 * the platform's internal response coordination, never a rescue
 * promise.
 */
export const SOS_ACK_ESCALATION_MINUTES = 10;
export const SOS_ACK_ESCALATION_MS = SOS_ACK_ESCALATION_MINUTES * 60_000;

export type SosQueueStatus = "pending" | "under_review" | "resolved_dismissed" | "resolved_warned" | "resolved_banned";

export interface SosQueueOrderInput {
  status: SosQueueStatus;
  assigned_to: number | null;
  created_at: Date;
}

/** Severity rank inside the SOS class: unhandled first, then claimed, then resolved. */
export function sosQueueRank(row: SosQueueOrderInput): number {
  if (row.status === "pending") return 0;
  if (row.status === "under_review") return 1;
  return 2;
}

/**
 * The queue comparator. Open classes sort oldest-first (longest
 * waiting first); the resolved class sorts newest-first (most recent
 * history first). Used by the queue endpoint so the order is one
 * tested rule, not an ad-hoc SQL fragment per call site.
 */
export function compareSosQueueRows(a: SosQueueOrderInput, b: SosQueueOrderInput): number {
  const rankDiff = sosQueueRank(a) - sosQueueRank(b);
  if (rankDiff !== 0) return rankDiff;
  const aTime = a.created_at.getTime();
  const bTime = b.created_at.getTime();
  return sosQueueRank(a) === 2 ? bTime - aTime : aTime - bTime;
}

/** Max rows the queue endpoint returns — applied AFTER ordering (see below). */
export const SOS_QUEUE_LIMIT = 200;

/**
 * The SQL ORDER BY encoding of compareSosQueueRows (PR #215 residual:
 * queue limit/order). The endpoint MUST order in SQL before its LIMIT:
 * limiting an unordered select first and sorting in memory afterwards
 * can drop the oldest unhandled SOS — the exact row the queue exists
 * to surface — whenever more than SOS_QUEUE_LIMIT SOS rows match.
 * Rank asc; open classes oldest-first; resolved newest-first (the
 * CASE arms yield NULL for the other class, pinned last explicitly).
 */
export function sosQueueOrderBy(): SQL[] {
  return [
    sql`CASE WHEN ${reportsTable.status} = 'pending' THEN 0 WHEN ${reportsTable.status} = 'under_review' THEN 1 ELSE 2 END`,
    sql`CASE WHEN ${reportsTable.status} IN ('pending', 'under_review') THEN ${reportsTable.created_at} END ASC NULLS LAST`,
    sql`CASE WHEN ${reportsTable.status} NOT IN ('pending', 'under_review') THEN ${reportsTable.created_at} END DESC NULLS LAST`,
  ];
}

/** When an unclaimed SOS escalates: created_at + the ack threshold. */
export function sosEscalationDueAt(row: { created_at: Date }): Date {
  return new Date(row.created_at.getTime() + SOS_ACK_ESCALATION_MS);
}

/** True when an open SOS has passed its ack threshold (claimed or not, for display). */
export function isSosOverdue(row: SosQueueOrderInput, now: Date): boolean {
  return sosQueueRank(row) < 2 && now.getTime() >= sosEscalationDueAt(row).getTime();
}

/**
 * The pool an SOS belongs to (steward visibility ruling, primary
 * 2027-01-02 10:20 CT): a request SOS resolves through the reported
 * request's community — the requester's community, since requests
 * carry no community of their own. A panic-button SOS has no request;
 * it resolves through the reporter's own community. Null when neither
 * resolves: visible to admins only (fail-closed, never global).
 */
export function resolveSosPoolId(input: {
  requester_community_id: number | null;
  reporter_community_id: number | null;
}): number | null {
  return input.requester_community_id ?? input.reporter_community_id ?? null;
}

/** A steward sees an SOS only when its pool is one of their grant pools. */
export function isSosInStewardPools(poolId: number | null, stewardPoolIds: readonly number[]): boolean {
  return poolId != null && stewardPoolIds.includes(poolId);
}

/**
 * Reporter email is withheld until the viewer has claimed the item
 * (contact runs in-app; email is not needed pre-claim). Admins are
 * exempt. Reporter name/notes stay visible pre-claim for triage.
 */
export function canSeeSosReporterEmail(input: {
  isAdmin: boolean;
  assigned_to: number | null;
  viewerId: number;
}): boolean {
  return input.isAdmin || (input.assigned_to != null && input.assigned_to === input.viewerId);
}

/**
 * Resolutions a STEWARD may close their own claimed SOS with.
 * resolved_banned is deliberately absent: under the enforcement
 * ladder (owner-approved 2027-01-02 09:12 CT) suspension/removal are
 * ADMIN human decisions — a steward closes with a dismissal or a
 * warning, and anything needing a ban escalates to admin review.
 */
export const SOS_STEWARD_CLOSE_STATUSES = ["resolved_dismissed", "resolved_warned"] as const;
export type SosStewardCloseStatus = (typeof SOS_STEWARD_CLOSE_STATUSES)[number];

export function isStewardCloseStatus(status: string): status is SosStewardCloseStatus {
  return (SOS_STEWARD_CLOSE_STATUSES as readonly string[]).includes(status);
}

/**
 * Who may close an SOS: an admin (any SOS, parity with the admin
 * review endpoint), or the steward who CLAIMED it — assignee =
 * response ownership, so the steward who owns the response is the
 * one who closes it. A steward may not close an unclaimed SOS or
 * another steward's claim; those read as conflicts, not successes.
 */
export function canCloseSos(input: {
  isAdmin: boolean;
  assigned_to: number | null;
  viewerId: number;
}): boolean {
  return input.isAdmin || (input.assigned_to != null && input.assigned_to === input.viewerId);
}

export interface SosQueueAccess {
  isAdmin: boolean;
  isSteward: boolean;
  /** Pools this steward may see/claim SOS for (empty for admins/non-stewards). */
  stewardPoolIds: number[];
}

/**
 * Queue access: admins (global), plus members holding active
 * (unrevoked) steward grants with a pool scope — the same grant shape
 * lib/account-labels requires before it will call anyone a steward.
 * Steward access is POOL-SCOPED: the returned pool list is the full
 * extent of what the steward may see or claim.
 */
export async function getSosQueueAccess(userId: number): Promise<SosQueueAccess> {
  const [user] = await db
    .select({ is_admin: usersTable.is_admin })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (user?.is_admin) return { isAdmin: true, isSteward: false, stewardPoolIds: [] };
  const grants = await db
    .select({ scope_community_id: userRolesTable.scope_community_id })
    .from(userRolesTable)
    .where(
      and(
        eq(userRolesTable.user_id, userId),
        eq(userRolesTable.role, "steward"),
        isNull(userRolesTable.revoked_at),
        isNotNull(userRolesTable.scope_community_id),
      ),
    );
  const stewardPoolIds = [
    ...new Set(grants.map((g) => g.scope_community_id).filter((id): id is number => id != null)),
  ];
  return { isAdmin: false, isSteward: stewardPoolIds.length > 0, stewardPoolIds };
}

/**
 * Escalation sweep: every SOS still unclaimed past the ack threshold
 * and never escalated is stamped (the stamp is the durable claim, via
 * a compare-and-set update) and re-alerted on the admin-only
 * safety_sos channel. Returns how many SOS reports were escalated.
 */
export async function processSosEscalations(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - SOS_ACK_ESCALATION_MS);
  const candidates = await db
    .select({
      id: reportsTable.id,
      reporter_id: reportsTable.reporter_id,
      reported_request_id: reportsTable.reported_request_id,
      description: reportsTable.description,
      created_at: reportsTable.created_at,
    })
    .from(reportsTable)
    .where(
      and(
        eq(reportsTable.type, "sos"),
        eq(reportsTable.status, "pending"),
        isNull(reportsTable.assigned_to),
        isNull(reportsTable.escalated_at),
        lt(reportsTable.created_at, cutoff),
      ),
    );
  let escalated = 0;
  for (const row of candidates) {
    // CAS: only the sweep that flips escalated_at from NULL owns the
    // re-alert, so concurrent instances cannot double-alert.
    const [claimed] = await db
      .update(reportsTable)
      .set({ escalated_at: now, updated_at: now })
      .where(and(eq(reportsTable.id, row.id), isNull(reportsTable.escalated_at)))
      .returning({ id: reportsTable.id });
    if (!claimed) continue;
    escalated += 1;
    try {
      broadcast({
        type: "safety_sos",
        payload: {
          escalated: true,
          report_id: row.id,
          request_id: row.reported_request_id,
          triggered_by: row.reporter_id,
          triggered_at: row.created_at.toISOString(),
          escalated_at: now.toISOString(),
          message: "🚨 SOS still unacknowledged — escalated to all stewards and admins. If this is an emergency, call 911.",
        },
      });
    } catch (err) {
      logger.error({ err, reportId: row.id }, "sos-escalation: re-alert broadcast failed after durable escalation stamp");
    }
    logger.warn({ reportId: row.id, createdAt: row.created_at }, "sos-escalation: unacknowledged SOS escalated");
  }
  if (escalated > 0) {
    logger.warn({ escalated }, "sos-escalation: sweep escalated unacknowledged SOS reports");
  }
  return escalated;
}

export const SOS_OPEN_STATUSES: SosQueueStatus[] = ["pending", "under_review"];
export const SOS_ALL_STATUSES: SosQueueStatus[] = [
  "pending",
  "under_review",
  "resolved_dismissed",
  "resolved_warned",
  "resolved_banned",
];
