import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  SOS_ACK_ESCALATION_MINUTES,
  SOS_STEWARD_CLOSE_STATUSES,
  canCloseSos,
  canSeeSosReporterEmail,
  compareSosQueueRows,
  isSosInStewardPools,
  isSosOverdue,
  isStewardCloseStatus,
  resolveSosPoolId,
  SOS_QUEUE_LIMIT,
  sosEscalationDueAt,
  sosQueueOrderBy,
  sosQueueRank,
  type SosQueueOrderInput,
} from "../lib/sos-queue";

/**
 * Steward SOS-first queue, slice 1(b)-i (owner SOS queue design rule,
 * 2027-01-02 08:23 CT). Before this slice an SOS was a plain reports
 * row in the generic admin list sorted newest-first: no assignee, no
 * due/escalation, and the oldest unhandled SOS sat at the bottom.
 *
 * The queue order is AUTOMATIC by construction: SOS class, oldest
 * unhandled first, then claimed oldest first, then resolved newest
 * first. A steward's only manual acts are claiming (assignee =
 * response ownership, CAS so it can never be double-owned), working,
 * and closing. An SOS unclaimed past the ack threshold escalates
 * exactly once (escalated_at is the durable claim) and re-alerts.
 */

const row = (over: Partial<SosQueueOrderInput>): SosQueueOrderInput => ({
  status: "pending",
  assigned_to: null,
  created_at: new Date("2027-01-02T10:00:00Z"),
  ...over,
});

describe("sos queue ordering (automatic, by construction)", () => {
  it("ranks unhandled above claimed above resolved", () => {
    expect(sosQueueRank(row({ status: "pending" }))).toBe(0);
    expect(sosQueueRank(row({ status: "under_review", assigned_to: 7 }))).toBe(1);
    expect(sosQueueRank(row({ status: "resolved_dismissed" }))).toBe(2);
    expect(sosQueueRank(row({ status: "resolved_banned" }))).toBe(2);
  });

  it("sorts the oldest unhandled SOS first, regardless of claim state elsewhere", () => {
    const oldestUnhandled = row({ created_at: new Date("2027-01-02T09:00:00Z") });
    const newerUnhandled = row({ created_at: new Date("2027-01-02T11:00:00Z") });
    const oldClaimed = row({ status: "under_review", assigned_to: 3, created_at: new Date("2027-01-02T08:00:00Z") });
    const sorted = [oldClaimed, newerUnhandled, oldestUnhandled].sort(compareSosQueueRows);
    expect(sorted).toEqual([oldestUnhandled, newerUnhandled, oldClaimed]);
  });

  it("sorts resolved SOS newest-first (recent history first)", () => {
    const older = row({ status: "resolved_warned", created_at: new Date("2027-01-02T08:00:00Z") });
    const newer = row({ status: "resolved_dismissed", created_at: new Date("2027-01-02T12:00:00Z") });
    expect([older, newer].sort(compareSosQueueRows)).toEqual([newer, older]);
  });
});

describe("sos queue SQL ordering (PR #215 residual: limit/order)", () => {
  it("encodes the comparator in SQL: rank, open oldest-first, resolved newest-first", () => {
    expect(sosQueueOrderBy()).toHaveLength(3);
    expect(SOS_QUEUE_LIMIT).toBe(200);
  });

  it("the queue endpoint orders in SQL before limiting, so the limit cannot drop the oldest unhandled SOS", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const queue = routes.slice(
      routes.indexOf('router.get("/reports/sos"'),
      routes.indexOf('router.post("/reports/sos/:id/claim"'),
    );
    const orderIdx = queue.indexOf(".orderBy(...sosQueueOrderBy())");
    const limitIdx = queue.indexOf(".limit(SOS_QUEUE_LIMIT)");
    expect(orderIdx).toBeGreaterThan(-1);
    expect(limitIdx).toBeGreaterThan(orderIdx);
    expect(queue).not.toContain(".limit(200)");
    const lib = await fs.readFile(new URL("../lib/sos-queue.ts", import.meta.url), "utf8");
    expect(lib).toContain("THEN 0 WHEN");
    expect(lib).toContain("ASC NULLS LAST");
    expect(lib).toContain("DESC NULLS LAST");
  });
});

describe("sos escalation threshold", () => {
  it("is due exactly SOS_ACK_ESCALATION_MINUTES after the SOS was raised", () => {
    const created = new Date("2027-01-02T10:00:00Z");
    expect(SOS_ACK_ESCALATION_MINUTES).toBe(10);
    expect(sosEscalationDueAt({ created_at: created }).toISOString()).toBe("2027-01-02T10:10:00.000Z");
  });

  it("marks only open SOS overdue, never resolved ones", () => {
    const created = new Date("2027-01-02T10:00:00Z");
    const later = new Date("2027-01-02T10:30:00Z");
    expect(isSosOverdue(row({ created_at: created }), later)).toBe(true);
    expect(isSosOverdue(row({ status: "under_review", assigned_to: 1, created_at: created }), later)).toBe(true);
    expect(isSosOverdue(row({ status: "resolved_dismissed", created_at: created }), later)).toBe(false);
    expect(isSosOverdue(row({ created_at: created }), new Date("2027-01-02T10:05:00Z"))).toBe(false);
  });
});

describe("sos pool scoping + email withholding (1(b)-i-fix)", () => {
  it("resolves the pool through the requester's community, falling back to the reporter's", () => {
    expect(resolveSosPoolId({ requester_community_id: 3, reporter_community_id: 9 })).toBe(3);
    expect(resolveSosPoolId({ requester_community_id: null, reporter_community_id: 9 })).toBe(9);
    expect(resolveSosPoolId({ requester_community_id: null, reporter_community_id: null })).toBeNull();
  });

  it("a steward sees only their own pools; an unresolvable pool is admin-only", () => {
    expect(isSosInStewardPools(3, [3, 5])).toBe(true);
    expect(isSosInStewardPools(4, [3, 5])).toBe(false);
    expect(isSosInStewardPools(null, [3, 5])).toBe(false);
    expect(isSosInStewardPools(3, [])).toBe(false);
  });

  it("reporter email is withheld until the viewer claims the item; admins exempt", () => {
    expect(canSeeSosReporterEmail({ isAdmin: false, assigned_to: null, viewerId: 7 })).toBe(false);
    expect(canSeeSosReporterEmail({ isAdmin: false, assigned_to: 8, viewerId: 7 })).toBe(false);
    expect(canSeeSosReporterEmail({ isAdmin: false, assigned_to: 7, viewerId: 7 })).toBe(true);
    expect(canSeeSosReporterEmail({ isAdmin: true, assigned_to: null, viewerId: 1 })).toBe(true);
  });

  it("access carries the steward's pool list, and both queue + claim enforce it", async () => {
    const lib = await fs.readFile(new URL("../lib/sos-queue.ts", import.meta.url), "utf8");
    expect(lib).toContain("stewardPoolIds");
    expect(lib).toContain("scope_community_id: userRolesTable.scope_community_id");
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const queue = routes.slice(
      routes.indexOf('router.get("/reports/sos"'),
      routes.indexOf('router.post("/reports/sos/:id/claim"'),
    );
    expect(queue).toContain("inArray(requesterUsersTable.community_id, access.stewardPoolIds)");
    expect(queue).toContain("inArray(usersTable.community_id, access.stewardPoolIds)");
    expect(queue).toContain("canSeeSosReporterEmail");
    expect(queue).toContain("reporter_email:");
    const claim = routes.slice(
      routes.indexOf('router.post("/reports/sos/:id/claim"'),
      routes.indexOf('router.get("/reports/:id"'),
    );
    expect(claim).toContain("isSosInStewardPools(resolveSosPoolId(target), access.stewardPoolIds)");
  });
});

describe("sos steward close path (1(b)-ii)", () => {
  it("stewards close with dismissed/warned only — banned stays admin-only", () => {
    expect(SOS_STEWARD_CLOSE_STATUSES).toEqual(["resolved_dismissed", "resolved_warned"]);
    expect(isStewardCloseStatus("resolved_dismissed")).toBe(true);
    expect(isStewardCloseStatus("resolved_warned")).toBe(true);
    expect(isStewardCloseStatus("resolved_banned")).toBe(false);
    expect(isStewardCloseStatus("pending")).toBe(false);
    expect(isStewardCloseStatus("under_review")).toBe(false);
  });

  it("only the claiming steward (or an admin) may close an SOS", () => {
    expect(canCloseSos({ isAdmin: false, assigned_to: null, viewerId: 7 })).toBe(false);
    expect(canCloseSos({ isAdmin: false, assigned_to: 8, viewerId: 7 })).toBe(false);
    expect(canCloseSos({ isAdmin: false, assigned_to: 7, viewerId: 7 })).toBe(true);
    expect(canCloseSos({ isAdmin: true, assigned_to: null, viewerId: 1 })).toBe(true);
    expect(canCloseSos({ isAdmin: true, assigned_to: 8, viewerId: 1 })).toBe(true);
  });

  it("close endpoint is pool-scoped, CAS on the assignee, and registered before /reports/:id", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const closeStart = routes.indexOf('router.post("/reports/sos/:id/close"');
    expect(closeStart).toBeGreaterThan(-1);
    expect(closeStart).toBeLessThan(routes.indexOf('router.get("/reports/:id"'));
    const close = routes.slice(closeStart, routes.indexOf('router.get("/reports/:id"'));
    expect(close).toContain("getSosQueueAccess(req.authenticatedUserId!)");
    expect(close).toContain("isSosInStewardPools(resolveSosPoolId(target), access.stewardPoolIds)");
    expect(close).toContain("eq(reportsTable.assigned_to, callerId)");
    expect(routes).toContain("z.enum(SOS_STEWARD_CLOSE_STATUSES)");
    expect(close).toContain("canCloseSos");
    expect(close).toContain("already resolved");
    expect(close).not.toContain("resolved_banned");
  });
});

describe("sos queue surfaces (source contract)", () => {
  it("migration 0226 adds assignee + escalation stamps to reports", async () => {
    const migration = await fs.readFile(
      new URL("../../../../lib/db/migrations/0226_sos_queue.sql", import.meta.url),
      "utf8",
    );
    expect(migration).toContain('"assigned_to" integer');
    expect(migration).toContain('"assigned_at" timestamp');
    expect(migration).toContain('"escalated_at" timestamp');
    const schema = await fs.readFile(
      new URL("../../../../lib/db/src/schema/reports.ts", import.meta.url),
      "utf8",
    );
    expect(schema).toContain('assigned_to: integer("assigned_to")');
    expect(schema).toContain('escalated_at: timestamp("escalated_at")');
  });

  it("serves a steward-or-admin queue before /reports/:id, with the unhandled count", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const queueStart = routes.indexOf('router.get("/reports/sos"');
    expect(queueStart).toBeGreaterThan(-1);
    expect(queueStart).toBeLessThan(routes.indexOf('router.get("/reports/:id"'));
    const queue = routes.slice(queueStart, routes.indexOf('router.post("/reports/sos/:id/claim"'));
    // Access is the steward-or-admin gate, NOT the admin-only middleware.
    expect(queue).toContain("getSosQueueAccess(req.authenticatedUserId!)");
    expect(queue).toContain('eq(reportsTable.type, "sos")');
    expect(queue).toContain("unhandled_count");
    expect(queue).toContain("compareSosQueueRows");
    expect(queue).toContain("escalation_due_at");
  });

  it("claims by compare-and-set so an SOS can never be double-owned", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const claimStart = routes.indexOf('router.post("/reports/sos/:id/claim"');
    expect(claimStart).toBeGreaterThan(-1);
    const claim = routes.slice(claimStart, routes.indexOf('router.get("/reports/:id"'));
    expect(claim).toContain("or(isNull(reportsTable.assigned_to), eq(reportsTable.assigned_to, callerId))");
    expect(claim).toContain('status: "under_review"');
    expect(claim).toContain("already claimed by another steward");
    expect(claim).toContain("already resolved");
  });

  it("escalation sweep stamps escalated_at by CAS and re-alerts on the admin-only channel", async () => {
    const lib = await fs.readFile(new URL("../lib/sos-queue.ts", import.meta.url), "utf8");
    expect(lib).toContain('eq(reportsTable.type, "sos")');
    expect(lib).toContain("isNull(reportsTable.escalated_at)");
    expect(lib).toContain("isNull(reportsTable.assigned_to)");
    expect(lib).toContain('type: "safety_sos"');
    expect(lib).toContain("escalated: true");
    // The steward grant shape matches account-labels: active + pool-scoped.
    expect(lib).toContain('eq(userRolesTable.role, "steward")');
    expect(lib).toContain("isNull(userRolesTable.revoked_at)");
    expect(lib).toContain("isNotNull(userRolesTable.scope_community_id)");

    const scheduler = await fs.readFile(new URL("../lib/scheduler.ts", import.meta.url), "utf8");
    expect(scheduler).toContain("startSosEscalationWorker");
    expect(scheduler).toContain("processSosEscalations()");
    const index = await fs.readFile(new URL("../index.ts", import.meta.url), "utf8");
    expect(index).toContain("startSosEscalationWorker()");
    expect(index).toContain('registerWorker("sos-escalation"');
  });

  it("admin panel renders the SOS queue first in the Reports tab", async () => {
    const admin = await fs.readFile(
      new URL("../../../pay-it-forward/src/pages/admin.tsx", import.meta.url),
      "utf8",
    );
    expect(admin).toContain("function SosQueueSection");
    expect(admin).toContain("unhandled SOS");
    expect(admin).toContain("/api/reports/sos/");
    expect(admin).toContain("Claim — I own this response");
    const sectionsStart = admin.indexOf("const SECTIONS = [", admin.indexOf("function ReportsTab"));
    const firstEntry = admin.slice(sectionsStart, sectionsStart + 200);
    expect(firstEntry).toContain('"sos"');
  });
});
