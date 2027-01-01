import { promises as fs } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import request from "supertest";

/**
 * §11 item 2.5 steward review surfaces: request reports get a dedicated
 * admin queue, the way Exchange and Griot reports already have one.
 * Before this, a steward reviewing a request report in the generic
 * /reports list saw only the report text — not the request's title,
 * lifecycle status, moderation state, or how many independent reports
 * were open against it — even though the review decision itself holds
 * or removes the request (see request-report-escalation).
 *
 * GET /reports/requests is admin-only, carries the request + requester
 * context and the open-report count on every row, keeps a report visible
 * even if its request row is gone (leftJoin), and is registered before
 * /reports/:id so Express cannot swallow "requests" as an id.
 *
 * The behavioral half below drives the real router (and the real
 * requireAdmin guard) against an in-memory mock of @workspace/db:
 * Hold a pending report via PATCH /reports/:id/review, then reload
 * GET /reports/requests?status=open and prove the held report is still
 * in the steward queue while resolved reports are not.
 */

type Row = Record<string, unknown>;
type ColumnRef = { table: string; column: string };
type Condition =
  | { kind: "and"; conditions: Array<Condition | undefined> }
  | { kind: "eq"; column: ColumnRef; value: unknown }
  | { kind: "inArray"; column: ColumnRef; values: unknown[] }
  | { kind: "isNotNull"; column: ColumnRef }
  | { kind: "isNull"; column: ColumnRef }
  | { kind: "sql" };

const table = (name: string): Row =>
  new Proxy(
    {},
    {
      get: (_target, prop) => ({ table: name, column: String(prop) }),
    },
  ) as Row;

const reportsTable = table("reports");
const requestsTable = table("requests");
const usersTable = table("users");

const users: Row[] = [
  {
    id: 1, name: "Admin", email: "admin@test", is_admin: true,
    approval_status: "approved", token_version: 0, is_suspended: false,
    trust_score: 5, deletion_status: "active",
  },
  {
    id: 2, name: "Member", email: "member@test", is_admin: false,
    approval_status: "approved", token_version: 0, is_suspended: false,
    trust_score: 5, deletion_status: "active",
  },
  {
    id: 3, name: "Reporter", email: "reporter@test", is_admin: false,
    approval_status: "approved", token_version: 0, is_suspended: false,
    trust_score: 5, deletion_status: "active",
  },
  {
    id: 4, name: "Requester", email: "requester@test", is_admin: false,
    approval_status: "approved", token_version: 0, is_suspended: false,
    trust_score: 5, deletion_status: "active",
  },
];

let reportRows: Row[] = [];
let requestRows: Row[] = [];

function resetFixtures(): void {
  const base = {
    reporter_id: 3,
    reported_user_id: null,
    reported_request_id: 10,
    reported_griot_story_id: null,
    reported_community_story_id: null,
    reported_exchange_listing_id: null,
    type: "safety",
    description: "concern",
    admin_notes: null,
    reviewed_by: null,
    reviewed_at: null,
    created_at: new Date("2027-01-01T00:00:00Z"),
    updated_at: new Date("2027-01-01T00:00:00Z"),
  };
  reportRows = [
    { ...base, id: 101, status: "pending" },
    { ...base, id: 102, status: "pending", reported_request_id: 11 },
    { ...base, id: 103, status: "resolved_dismissed" },
    { ...base, id: 104, status: "resolved_warned" },
    { ...base, id: 105, status: "resolved_banned" },
    { ...base, id: 106, status: "pending", reported_request_id: null },
  ];
  requestRows = [
    {
      id: 10, requester_id: 4, title: "Ride", description: "ride",
      category: "ride", urgency: "normal", status: "open",
      moderation_status: "approved", moderation_reason: null,
    },
    {
      id: 11, requester_id: 4, title: "Errand", description: "errand",
      category: "errand", urgency: "normal", status: "open",
      moderation_status: "approved", moderation_reason: null,
    },
  ];
}

function matches(row: Row, condition: Condition | undefined): boolean {
  if (!condition) return true;
  switch (condition.kind) {
    case "and":
      return condition.conditions.every((c) => matches(row, c));
    case "eq":
      return row[condition.column.column] === condition.value;
    case "inArray":
      return condition.values.includes(row[condition.column.column]);
    case "isNotNull":
      return row[condition.column.column] !== null
        && row[condition.column.column] !== undefined;
    case "isNull":
      return row[condition.column.column] === null
        || row[condition.column.column] === undefined;
    case "sql":
      return true;
  }
}

function rowsFor(tableName: string): Row[] {
  if (tableName === "reports") return reportRows;
  if (tableName === "requests") return requestRows;
  if (tableName === "users") return users;
  return [];
}

function project(tableName: string, row: Row, selection?: Row): Row {
  if (!selection) return { ...row };
  if (tableName === "reports" && "open_report_count" in selection) {
    const reporter = users.find((u) => u.id === row.reporter_id);
    const target = requestRows.find((r) => r.id === row.reported_request_id);
    const requester = users.find((u) => u.id === target?.requester_id);
    return {
      ...row,
      reporter_name: reporter?.name ?? null,
      reporter_email: reporter?.email ?? null,
      requester_name: requester?.name ?? null,
      request_title: target?.title ?? null,
      request_description: target?.description ?? null,
      request_category: target?.category ?? null,
      request_urgency: target?.urgency ?? null,
      request_status: target?.status ?? null,
      request_moderation_status: target?.moderation_status ?? null,
      request_moderation_reason: target?.moderation_reason ?? null,
      open_report_count: reportRows.filter(
        (r) => r.reported_request_id === row.reported_request_id
          && (r.status === "pending" || r.status === "under_review"),
      ).length,
    };
  }
  const out: Row = {};
  for (const key of Object.keys(selection)) out[key] = row[key];
  return out;
}

class SelectQuery implements PromiseLike<Row[]> {
  private condition: Condition | undefined;
  private limitCount: number | undefined;

  constructor(
    private readonly tableName: string,
    private readonly selection?: Row,
  ) {}

  leftJoin(): this { return this; }
  innerJoin(): this { return this; }
  where(condition: Condition): this { this.condition = condition; return this; }
  orderBy(): this { return this; }
  limit(count: number): Promise<Row[]> {
    this.limitCount = count;
    return Promise.resolve(this.execute());
  }

  private execute(): Row[] {
    const filtered = rowsFor(this.tableName)
      .filter((row) => matches(row, this.condition));
    if (this.selection && Object.keys(this.selection).length === 1
      && "count" in this.selection) {
      return [{ count: filtered.length }];
    }
    const limited = this.limitCount === undefined
      ? filtered
      : filtered.slice(0, this.limitCount);
    return limited.map((row) => project(this.tableName, row, this.selection));
  }

  then<TResult1 = Row[], TResult2 = never>(
    onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }
}

class UpdateQuery implements PromiseLike<Row[]> {
  private values: Row = {};
  private condition: Condition | undefined;
  private applied: Row[] | undefined;

  constructor(private readonly tableName: string) {}

  set(values: Row): this { this.values = values; return this; }
  where(condition: Condition): this { this.condition = condition; return this; }

  private apply(): Row[] {
    if (!this.applied) {
      this.applied = rowsFor(this.tableName)
        .filter((row) => matches(row, this.condition));
      for (const row of this.applied) Object.assign(row, this.values);
    }
    return this.applied;
  }

  returning(selection?: Row): Promise<Row[]> {
    return Promise.resolve(
      this.apply().map((row) => project(this.tableName, row, selection)),
    );
  }

  then<TResult1 = Row[], TResult2 = never>(
    onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.apply()).then(onfulfilled, onrejected);
  }
}

const mockDb = {
  select: (selection?: Row) => ({
    from: (target: Row) => {
      const marker = target.id as ColumnRef;
      return new SelectQuery(marker.table, selection);
    },
  }),
  update: (target: Row) => new UpdateQuery((target.id as ColumnRef).table),
  transaction: async (fn: (tx: typeof mockDb) => Promise<void>) => fn(mockDb),
  insert: () => ({ values: async () => undefined }),
};

jest.unstable_mockModule("@workspace/db", () => ({
  db: mockDb,
  reportsTable,
  requestsTable,
  usersTable,
  griotStoriesTable: table("griot_stories"),
  communityStoriesTable: table("community_stories"),
  exchangeListingsTable: table("exchange_listings"),
  exchangeModerationReviewHistoryTable: table("exchange_moderation_review_history"),
}));

jest.unstable_mockModule("drizzle-orm", () => ({
  eq: (column: ColumnRef, value: unknown): Condition => ({ kind: "eq", column, value }),
  and: (...conditions: Array<Condition | undefined>): Condition => ({ kind: "and", conditions }),
  desc: (column: ColumnRef) => column,
  sql: Object.assign(() => ({ kind: "sql" }), { join: () => ({ kind: "sql" }), raw: () => ({ kind: "sql" }) }),
  inArray: (column: ColumnRef, values: unknown[]): Condition => ({ kind: "inArray", column, values }),
  isNotNull: (column: ColumnRef): Condition => ({ kind: "isNotNull", column }),
  isNull: (column: ColumnRef): Condition => ({ kind: "isNull", column }),
}));

jest.unstable_mockModule("drizzle-orm/pg-core", () => ({
  alias: (_target: Row, name: string) => table(name),
}));

jest.unstable_mockModule("../lib/ws-hub.js", () => ({
  broadcast: jest.fn(),
  disconnectUserSockets: jest.fn(),
}));

jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.unstable_mockModule("../middlewares/auth.js", () => ({
  requireAuth: (
    req: { headers: Record<string, string | undefined>; authenticatedUserId?: number; authenticatedTokenVersion?: number },
    res: { status: (code: number) => { json: (body: Row) => void } },
    next: () => void,
  ) => {
    const id = Number(req.headers["x-user-id"]);
    if (!id) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.authenticatedUserId = id;
    req.authenticatedTokenVersion = 0;
    next();
  },
}));

jest.unstable_mockModule("../middlewares/rate-limit.js", () => ({
  adminLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.unstable_mockModule("../lib/message-notifications.js", () => ({
  createMessageNotification: jest.fn(async () => undefined),
}));

jest.unstable_mockModule("../lib/report-validation.js", () => ({
  CreateReportBody: {
    safeParse: () => ({ success: false, error: { issues: [] } }),
  },
}));

jest.unstable_mockModule("../routes/community-stories.js", () => ({
  viewerCanReadStory: jest.fn(async () => false),
}));

describe("request report steward queue (§11 item 2.5)", () => {
  it("serves an admin-only request-report queue enriched with request context", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");

    const queueStart = routes.indexOf('router.get("/reports/requests"');
    expect(queueStart).toBeGreaterThan(-1);
    // Registered before the :id route, or it is unreachable.
    expect(queueStart).toBeLessThan(routes.indexOf('router.get("/reports/:id"'));
    const queue = routes.slice(queueStart, routes.indexOf('router.get("/reports/:id"'));

    expect(queue).toContain("requireAuth, requireAdmin(), adminLimiter");
    expect(queue).toContain("isNotNull(reportsTable.reported_request_id)");

    // The request context a steward needs to judge the report.
    expect(queue).toContain("request_title: requestsTable.title");
    expect(queue).toContain("request_status: requestsTable.status");
    expect(queue).toContain("request_moderation_status: requestsTable.moderation_status");
    expect(queue).toContain("requester_name: requesterUsersTable.name");
    expect(queue).toContain("reporter_name: usersTable.name");

    // Independent open reports against the same request are counted.
    expect(queue).toContain("open_report_count: sql<number>`(");
    expect(queue).toContain("open_report.reported_request_id = ${reportsTable.reported_request_id}");
    expect(queue).toContain("open_report.status IN ('pending', 'under_review')");

    // A deleted request must not silently drop its report from the queue.
    expect(queue).toContain(".leftJoin(requestsTable, eq(reportsTable.reported_request_id, requestsTable.id))");

    // Open means pending + held: a report held under_review must stay in
    // the default steward queue after Hold + reload, not vanish from it.
    expect(queue).toContain('status === "open"');
    expect(queue).toContain('inArray(reportsTable.status, ["pending", "under_review"])');

    // The queue reuses the shared report status vocabulary.
    expect(queue).toContain('"pending", "under_review", "resolved_dismissed", "resolved_warned", "resolved_banned"');
  });
});

describe("request report steward queue behavior (mocked db)", () => {
  let app: express.Express;

  beforeAll(async () => {
    const { default: router } = await import("../routes/reports.js");
    app = express();
    app.use(express.json());
    app.use(router);
  });

  beforeEach(() => {
    resetFixtures();
  });

  it("keeps a held report in ?status=open after Hold + reload, excluding resolved", async () => {
    const before = await request(app)
      .get("/reports/requests?status=open")
      .set("x-user-id", "1");
    expect(before.status).toBe(200);
    expect(before.body.map((r: Row) => r.id).sort()).toEqual([101, 102]);

    // Hold: the steward review action moves pending -> under_review.
    const hold = await request(app)
      .patch("/reports/101/review")
      .set("x-user-id", "1")
      .send({ status: "under_review" });
    expect(hold.status).toBe(200);
    expect(reportRows.find((r) => r.id === 101)?.status).toBe("under_review");

    // Reload: the held report must still be in the open queue alongside
    // the still-pending one; every resolved status stays out.
    const after = await request(app)
      .get("/reports/requests?status=open")
      .set("x-user-id", "1");
    expect(after.status).toBe(200);
    const byId = new Map(after.body.map((r: Row) => [r.id, r]));
    expect([...byId.keys()].sort()).toEqual([101, 102]);
    expect(byId.get(101)?.status).toBe("under_review");
    expect(byId.get(102)?.status).toBe("pending");
    for (const resolvedId of [103, 104, 105]) {
      expect(byId.has(resolvedId)).toBe(false);
    }
  });

  it("rejects a non-admin from the steward queue", async () => {
    const res = await request(app)
      .get("/reports/requests?status=open")
      .set("x-user-id", "2");
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("Admin access required");
  });
});
