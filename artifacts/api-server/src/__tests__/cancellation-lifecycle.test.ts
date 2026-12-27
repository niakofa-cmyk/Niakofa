import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const choiceRow = {
  id: 41,
  requester_id: 7,
  helper_id: null,
  last_cancelled_by_helper_id: 11,
  status: "helper_cancelled_pending_choice",
};
const rematchRow = {
  id: 42,
  requester_id: 8,
  helper_id: null,
  last_cancelled_by_helper_id: 12,
  status: "open",
};
const reviewRow = {
  id: 80,
  request_id: 80,
  requester_id: 18,
  helper_id: 19,
  status: "needs_review",
  stage: "after_work_started",
  evidence: {},
};
let selectResults: unknown[][] = [];
let updateResults: unknown[][] = [];
const sendPushToUser = jest.fn(async () => undefined);
const settleRequestCancellation = jest.fn(async () => ({ status: "settled" }));
const resolveHeldSettlement = jest.fn(async () => ({ ok: true, status: "settled" }));
const finalizeCancellationDisputeAward = jest.fn(async () => ({ ok: true }));
const resolveCancellationDispute = jest.fn(async () => ({ ok: true, status: "settled" }));
const db = {
  select: jest.fn(() => ({
    from: () => ({
      where: () => ({
        limit: async () => selectResults.shift() ?? [],
      }),
    }),
  })),
  update: jest.fn(() => ({
    set: () => ({
      where: () => ({
        returning: async () => updateResults.shift() ?? [],
      }),
    }),
  })),
};

jest.unstable_mockModule("@workspace/db", () => ({
  db,
  requestsTable: new Proxy({}, { get: (_target, key) => key }),
  requestCancellationSettlementsTable: new Proxy({}, { get: (_target, key) => key }),
}));
jest.unstable_mockModule("drizzle-orm", () => ({
  and: jest.fn(),
  eq: jest.fn(),
  inArray: jest.fn(),
  isNull: jest.fn(),
  lte: jest.fn(),
}));
jest.unstable_mockModule("../lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.unstable_mockModule("../lib/cancellation-settlement", () => ({
  finalizeCancellationDisputeAward,
  resolveCancellationDispute,
  settleRequestCancellation,
  resolveHeldSettlement,
}));
jest.unstable_mockModule("../routes/push", () => ({ sendPushToUser }));

const { processCancellationLifecycle } = await import("../workers/cancellation-lifecycle");

describe("cancellation lifecycle timeouts", () => {
  beforeEach(() => {
    selectResults = [
      [choiceRow],
      [rematchRow],
      [],
      [],
      [],
      [],
    ];
    updateResults = [[choiceRow], [rematchRow]];
    sendPushToUser.mockClear();
    settleRequestCancellation.mockClear();
    resolveHeldSettlement.mockClear();
    finalizeCancellationDisputeAward.mockClear();
  });

  it("auto-cancels and refunds when the requester makes no choice within five minutes", async () => {
    await processCancellationLifecycle(new Date("2026-12-27T12:05:00Z"));
    expect(settleRequestCancellation).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ id: 41 }),
      actor: "helper",
      reason: "helper_cancel_choice_timeout",
    }));
    expect(sendPushToUser).toHaveBeenCalledWith(7, expect.objectContaining({
      title: "Request cancelled and refunded",
    }));
  });

  it("auto-cancels and refunds after the 15-minute rematch window", async () => {
    await processCancellationLifecycle(new Date("2026-12-27T12:15:00Z"));
    expect(settleRequestCancellation).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ id: 42 }),
      actor: "helper",
      reason: "helper_rematch_window_expired",
    }));
    expect(sendPushToUser).toHaveBeenCalledWith(8, expect.objectContaining({
      title: "No replacement helper accepted",
    }));
  });

  it("sends the 24-hour reminder and closes evidence at 48 hours without bypassing admin review", async () => {
    selectResults = [[], [], [], [reviewRow], [reviewRow], [], [], [], [], []];
    updateResults = [{ id: reviewRow.id }, { id: reviewRow.id }].map((row) => [row]);
    await processCancellationLifecycle(new Date("2026-12-29T12:00:00Z"));
    expect(sendPushToUser).toHaveBeenCalledWith(18, expect.objectContaining({
      title: "Evidence reminder for your cancellation review",
    }));
    expect(resolveHeldSettlement).not.toHaveBeenCalled();
    expect(sendPushToUser).toHaveBeenCalledWith(19, expect.objectContaining({
      title: "Cancellation evidence window closed",
    }));
  });

  it("applies the evidence-based default at the five-business-day decision deadline", async () => {
    selectResults = [[], [], [], [], [], [reviewRow], [], [], [], []];
    updateResults = [];
    await processCancellationLifecycle(new Date("2027-01-05T23:00:00Z"));
    expect(resolveHeldSettlement).toHaveBeenCalledWith(expect.objectContaining({
      settlementId: reviewRow.id,
      completedShare: 0,
      note: expect.stringContaining("five-business-day deadline"),
    }));
    expect(sendPushToUser).toHaveBeenCalledWith(18, expect.objectContaining({
      title: "Cancellation review decided by default",
    }));
  });

  it.each([
    ["pays verified completed work", { decision_defaulted: false }, "helper"],
    ["refunds work no administrator verified", { decision_defaulted: true }, "requester"],
  ])("missed dispute deadline %s", async (_label, evidence, awardTo) => {
    resolveCancellationDispute.mockClear();
    selectResults = [[], [], [], [], [], [], [{ ...reviewRow, status: "dispute_pending", evidence }], [], [], []];
    updateResults = [];
    await processCancellationLifecycle(new Date("2027-01-12T23:00:00Z"));
    expect(resolveCancellationDispute).toHaveBeenCalledWith(expect.objectContaining({ awardTo }));
  });

  it("finalizes a requester-awarded dispute when the appeal decision deadline passes", async () => {
    const appealRow = {
      ...reviewRow,
      id: 81,
      status: "appeal_pending",
      dispute_awarded_to: "requester",
      appeal_submitted_at: new Date("2027-01-04T15:00:00Z"),
      dispute_finalized_at: null,
    };
    selectResults = [[], [], [], [], [], [], [], [], [], [appealRow]];
    updateResults = [[{ id: appealRow.id }]];
    await processCancellationLifecycle(new Date("2027-01-12T23:00:00Z"));
    expect(finalizeCancellationDisputeAward).toHaveBeenCalledWith(expect.objectContaining({
      settlementId: appealRow.id,
      force: true,
    }));
    expect(sendPushToUser).toHaveBeenCalledWith(18, expect.objectContaining({
      title: "Appeal decided by default",
    }));
  });
});
