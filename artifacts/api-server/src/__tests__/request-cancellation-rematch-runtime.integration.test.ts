import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import request from "supertest";
import { pool } from "@workspace/db";
import { parseAuth, signTokenById } from "../middlewares/auth";

type SyntheticActor = { id: number; token: string };
type RefundParams = { payment_intent: string; amount?: number; metadata?: Record<string, string> };
type RefundOptions = { idempotencyKey?: string };

const refundResults = new Map<string, { id: string; amount: number; status: string }>();
const refundCreate = jest.fn(async (params: RefundParams, options?: RefundOptions) => {
  const key = options?.idempotencyKey ?? "missing-idempotency-key";
  const existing = refundResults.get(key);
  if (existing) return existing;
  const result = { id: `re_synthetic_${refundResults.size + 1}`, amount: params.amount ?? 4_000, status: "succeeded" };
  refundResults.set(key, result);
  return result;
});
const paymentIntentRetrieve = jest.fn(async (id: string) => ({
  id,
  status: "requires_capture",
  amount_capturable: 1_500,
  amount_received: 0,
}));
const paymentIntentCancel = jest.fn(async (id: string) => ({ id, status: "canceled" }));
const syntheticStripe = {
  refunds: { create: refundCreate },
  paymentIntents: { retrieve: paymentIntentRetrieve, cancel: paymentIntentCancel },
  webhooks: { constructEvent: jest.fn() },
};
jest.unstable_mockModule("stripe", () => ({
  default: class SyntheticStripe {
    constructor() {
      return syntheticStripe as unknown as SyntheticStripe;
    }
  },
}));

const sendPushToUser = jest.fn(async () => ({ status: "no_subscriptions" }));
const sendPushToNearbyHelpers = jest.fn(async () => ({ delivered: 0 }));
const sendPushToAllHelpers = jest.fn(async () => ({ delivered: 0 }));
const nearbyRequestAlert = jest.fn((row: { id: number; title: string; urgency: string }) => ({
  radiusMiles: row.urgency === "emergency" || row.urgency === "high" ? 15 : 5,
  payload: {
    title: "Synthetic replacement request",
    body: row.title,
    urgency: row.urgency,
    requestId: row.id,
    notifType: "nearby_requests",
  },
}));
jest.unstable_mockModule("../routes/push", () => ({
  sendPushToUser,
  sendPushToNearbyHelpers,
  sendPushToAllHelpers,
  nearbyRequestAlert,
}));

const integrationEnabled = process.env.REQUEST_CANCELLATION_REMATCH_RUNTIME_TEST === "1";
const suite = integrationEnabled ? describe : describe.skip;
const REQUEST_LAT = 32.77673;
const REQUEST_LNG = -96.79701;
const HELPER_LAT = 32.78;
const HELPER_LNG = -96.8;
const CANCELLATION_POLICY_VERSION = "cancellation-2026-12-27-v1";

const [{ default: requestsRouter }, { processCancellationLifecycle }] = await Promise.all([
  import("../routes/requests"),
  import("../workers/cancellation-lifecycle"),
]);

suite("synthetic request cancellation and rematch runtime", () => {
  const app = express();
  const marker = `SYNTHETIC_CANCEL_REMATCH_${randomUUID()}`;
  const actors: Record<string, SyntheticActor> = {};
  const requestIds: number[] = [];
  const paymentIntentByRequestId = new Map<number, string>();
  let hubId = 0;
  let testRequestStart = 0;

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", requestsRouter);

  async function createActor(key: string, helper = false): Promise<void> {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users
         (name, email, approval_status, helper_status, helper_mode_active, is_helper,
          is_suspended, deletion_status, is_disposable_test_account, lat, lng)
       VALUES ($1, $2, 'approved', $3, $4, $5, false, 'active', true, $6, $7)
       RETURNING id`,
      [
        `${marker} ${key}`,
        `${marker.toLowerCase()}-${key}@test.invalid`,
        helper ? "approved" : "offline",
        helper,
        helper,
        helper ? HELPER_LAT : REQUEST_LAT,
        helper ? HELPER_LNG : REQUEST_LNG,
      ],
    );
    const id = rows[0].id;
    actors[key] = { id, token: signTokenById(id, 0) };
  }

  async function createRequest(options: {
    status?: "claimed" | "arrived";
    urgency?: "medium" | "emergency";
    travelAuthorization?: boolean;
  } = {}): Promise<{ id: number; paymentIntentId: string; authorizationExpiresAt: Date | null }> {
    const status = options.status ?? "claimed";
    const arrivedAt = status === "arrived" ? new Date() : null;
    const arrivalLat = arrivedAt ? REQUEST_LAT : null;
    const arrivalLng = arrivedAt ? REQUEST_LNG : null;
    const travelAuthorization = options.travelAuthorization === true;
    const paymentIntentId = `pi_synthetic_${randomUUID().replaceAll("-", "")}`;
    const authorizationExpiresAt = travelAuthorization
      ? new Date(Date.now() + 12 * 60 * 60 * 1000)
      : null;

    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO help_requests
         (title, description, category, urgency, status, payment_type, pay_it_forward_amount,
          requester_id, helper_id, lat, lng, hub_id, moderation_status,
          cancellation_policy_version, cancellation_policy_accepted_at, claimed_at,
          arrived_at, arrival_lat, arrival_lng, work_started_at,
          travel_authorization_required, travel_authorization_intent_id,
          travel_authorization_status, travel_authorization_max_cents,
          travel_authorization_captured_cents, travel_authorization_expires_at)
       VALUES ($1, 'Synthetic cancellation and rematch fixture', 'errands', $2, $3,
               'immediate', 40, $4, $5, $6, $7, $8, 'approved', $9, NOW(), NOW(),
               $10, $11, $12, NULL, $13, $14, $15, $16, 0, $17)
       RETURNING id`,
      [
        `${marker} ${status} ${randomUUID()}`,
        options.urgency ?? "medium",
        status,
        actors.requester.id,
        actors.formerHelper.id,
        REQUEST_LAT,
        REQUEST_LNG,
        hubId,
        CANCELLATION_POLICY_VERSION,
        arrivedAt,
        arrivalLat,
        arrivalLng,
        travelAuthorization,
        travelAuthorization ? `pi_synthetic_auth_${randomUUID().replaceAll("-", "")}` : null,
        travelAuthorization ? "authorized" : "not_required",
        travelAuthorization ? 1_500 : 0,
        authorizationExpiresAt,
      ],
    );
    const id = rows[0].id;
    requestIds.push(id);
    paymentIntentByRequestId.set(id, paymentIntentId);
    await pool.query(
      `INSERT INTO payment_transactions
         (request_id, requester_id, amount, state, payment_type, stripe_payment_intent_id)
       VALUES ($1, $2, 40, 'completed', 'immediate', $3)`,
      [id, actors.requester.id, paymentIntentId],
    );
    return { id, paymentIntentId, authorizationExpiresAt };
  }

  function withAuth(actorKey: string, route: string) {
    return request(app)
      .post(route)
      .set("Authorization", `Bearer ${actors[actorKey].token}`);
  }

  function releaseAs(actorKey: string, requestId: number) {
    return withAuth(actorKey, `/api/requests/${requestId}/cancel`).send({ reason: "other" });
  }

  function chooseAs(actorKey: string, requestId: number, choice: "rematch" | "cancel", body: Record<string, unknown> = {}) {
    return withAuth(actorKey, `/api/requests/${requestId}/cancel-choice`).send({ ...body, choice });
  }

  function claimAs(actorKey: string, requestId: number) {
    return withAuth(actorKey, `/api/requests/${requestId}/claim`).send({});
  }

  function detailAs(actorKey: string, requestId: number) {
    return request(app)
      .get(`/api/requests/${requestId}`)
      .set("Authorization", `Bearer ${actors[actorKey].token}`);
  }

  async function getRequestState(requestId: number): Promise<Record<string, unknown>> {
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT id, status, helper_id, requester_id, arrived_at, arrival_lat, arrival_lng,
              helper_cancelled_at, cancel_choice_deadline, rematch_deadline,
              travel_authorization_status, travel_authorization_intent_id,
              travel_authorization_captured_cents, travel_authorization_expires_at
         FROM help_requests WHERE id = $1`,
      [requestId],
    );
    return rows[0];
  }

  async function getSettlement(requestId: number): Promise<Record<string, unknown> | null> {
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT status, requester_refund_cents, helper_payout_cents, travel_reimbursement_cents,
              stripe_refund_id, settlement_key
         FROM request_cancellation_settlements WHERE request_id = $1`,
      [requestId],
    );
    return rows[0] ?? null;
  }

  async function getNoShowCount(userId: number): Promise<number> {
    const { rows } = await pool.query<{ no_show_count: number }>(
      "SELECT no_show_count FROM users WHERE id = $1",
      [userId],
    );
    return rows[0].no_show_count;
  }

  async function waitForNoShowCount(userId: number, expected: number): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      if (await getNoShowCount(userId) === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`No-show counter did not reach the expected synthetic value for helper ${userId}.`);
  }

  async function cleanupRequestIds(ids: number[]): Promise<void> {
    if (!ids.length) return;
    const entityIds = ids.map(String);
    await pool.query("DELETE FROM realtime_event_log WHERE entity_id = ANY($1::text[])", [entityIds]);
    await pool.query("DELETE FROM request_cancellation_settlements WHERE request_id = ANY($1::int[])", [ids]);
    await pool.query("DELETE FROM request_helpers WHERE request_id = ANY($1::int[])", [ids]);
    await pool.query("DELETE FROM payment_transactions WHERE request_id = ANY($1::int[])", [ids]);
    await pool.query("DELETE FROM help_requests WHERE id = ANY($1::int[])", [ids]);
    for (const id of ids) paymentIntentByRequestId.delete(id);
  }

  async function waitForDispatchRows(requestId: number, minimum: number): Promise<Array<{
    event_type: string;
    audience_user_ids: number[];
    payload: unknown;
  }>> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const { rows } = await pool.query<{
        event_type: string;
        audience_user_ids: number[];
        payload: unknown;
      }>(
        `SELECT event_type, audience_user_ids, payload
           FROM realtime_event_log WHERE entity_id = $1
          ORDER BY occurred_at, event_id`,
        [String(requestId)],
      );
      if (rows.length >= minimum) return rows;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error(`Timed out waiting for ${minimum} synthetic dispatch events for request ${requestId}.`);
  }

  beforeAll(async () => {
    const { rows: databaseRows } = await pool.query<{
      database_name: string;
      address: string;
      port: number;
    }>(
      "SELECT current_database() AS database_name, host(inet_server_addr()) AS address, inet_server_port() AS port",
    );
    if (!/^niakofa_cancellation_rematch_test_[A-Za-z0-9_]+$/.test(databaseRows[0]?.database_name ?? "")
      || databaseRows[0]?.address !== "127.0.0.1"
      || !Number.isInteger(databaseRows[0]?.port)) {
      throw new Error("Cancellation/rematch runtime tests require an isolated loopback niakofa_cancellation_rematch_test_* database.");
    }

    const { rows: hubs } = await pool.query<{ id: number }>(
      `INSERT INTO diaspora_hubs (name, region_label, lat, lng, status)
       VALUES ($1, 'Synthetic cancellation test region', $2, $3, 'pending')
       RETURNING id`,
      [`${marker}_hub`, REQUEST_LAT, REQUEST_LNG],
    );
    hubId = hubs[0].id;
    await createActor("requester");
    await createActor("formerHelper", true);
    await createActor("newHelper", true);
    await createActor("unrelated", true);
  }, 30_000);

  beforeEach(() => {
    testRequestStart = requestIds.length;
    refundResults.clear();
    refundCreate.mockClear();
    paymentIntentRetrieve.mockClear();
    paymentIntentCancel.mockClear();
    sendPushToUser.mockClear();
    sendPushToNearbyHelpers.mockClear();
    sendPushToAllHelpers.mockClear();
    nearbyRequestAlert.mockClear();
  });

  afterEach(async () => {
    const createdIds = requestIds.splice(testRequestStart);
    for (const id of createdIds) {
      try {
        await waitForDispatchRows(id, 1);
      } catch {
        // Some rejection paths create no dispatch row; cleanup still stays exact to this fixture.
      }
    }
    await cleanupRequestIds(createdIds);
  });

  afterAll(async () => {
    const actorIds = Object.values(actors).map((actor) => actor.id);
    await cleanupRequestIds(requestIds.splice(0));
    if (hubId) await pool.query("DELETE FROM diaspora_hubs WHERE id = $1", [hubId]);
    if (actorIds.length) {
      await pool.query("DELETE FROM message_notifications WHERE user_id = ANY($1::int[])", [actorIds]);
      await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [actorIds]);
    }
    await pool.end();
  }, 30_000);

  it("replays a pre-arrival helper release without repeating state or notifications", async () => {
    const { id } = await createRequest({ status: "claimed" });
    const noShowCountBefore = await getNoShowCount(actors.formerHelper.id);
    const first = await releaseAs("formerHelper", id);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("helper_cancelled_pending_choice");
    const firstState = await getRequestState(id);
    expect(firstState).toMatchObject({ status: "helper_cancelled_pending_choice", helper_id: null });
    await waitForNoShowCount(actors.formerHelper.id, noShowCountBefore + 1);
    const noShowCountAfterFirst = await getNoShowCount(actors.formerHelper.id);
    const pushCount = sendPushToUser.mock.calls.length;

    const retry = await releaseAs("formerHelper", id);
    expect(retry.status).toBe(200);
    expect(retry.body.idempotent).toBe(true);
    expect(retry.body.id).toBe(id);
    expect(await getRequestState(id)).toEqual(firstState);
    expect(await getNoShowCount(actors.formerHelper.id)).toBe(noShowCountAfterFirst);
    expect(sendPushToUser).toHaveBeenCalledTimes(pushCount);
    expect(sendPushToNearbyHelpers).not.toHaveBeenCalled();
    expect(sendPushToUser.mock.calls.map(([userId]) => userId)).toEqual([actors.requester.id]);
  }, 20_000);

  it("rematches after synthetic arrival, permits the replacement claim, and scopes exact location", async () => {
    const { id, authorizationExpiresAt } = await createRequest({
      status: "arrived",
      urgency: "emergency",
      travelAuthorization: true,
    });
    const release = await releaseAs("formerHelper", id);
    expect(release.status).toBe(200);
    expect(release.body.status).toBe("helper_cancelled_pending_choice");
    expect((await getRequestState(id)).arrived_at).toBeTruthy();

    const rematch = await chooseAs("requester", id, "rematch");
    expect(rematch.status).toBe(200);
    expect(rematch.body.status).toBe("open");
    const reopened = await getRequestState(id);
    expect(reopened).toMatchObject({ status: "open", helper_id: null, arrived_at: null, arrival_lat: null, arrival_lng: null });
    const rematchDeadline = new Date(String(reopened.rematch_deadline));
    expect(rematchDeadline.getTime() - Date.now()).toBeGreaterThan(14 * 60 * 1000);
    expect(rematchDeadline.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(reopened.travel_authorization_status).toBe("authorized");
    expect(Math.abs(
      new Date(String(reopened.travel_authorization_expires_at)).getTime() - authorizationExpiresAt!.getTime(),
    )).toBeLessThan(1_000);
    expect(reopened.travel_authorization_captured_cents).toBe(0);
    expect(paymentIntentRetrieve).not.toHaveBeenCalled();
    expect(paymentIntentCancel).not.toHaveBeenCalled();

    const requesterBeforeClaim = await detailAs("requester", id);
    expect(requesterBeforeClaim.status).toBe(200);
    expect(requesterBeforeClaim.body.lat).toBe(REQUEST_LAT);
    expect(requesterBeforeClaim.body.lng).toBe(REQUEST_LNG);
    const formerBeforeClaim = await detailAs("formerHelper", id);
    const unrelatedBeforeClaim = await detailAs("unrelated", id);
    expect(formerBeforeClaim.status).toBe(200);
    expect(unrelatedBeforeClaim.status).toBe(200);
    expect(formerBeforeClaim.body.lat).not.toBe(REQUEST_LAT);
    expect(formerBeforeClaim.body.lng).not.toBe(REQUEST_LNG);
    expect(unrelatedBeforeClaim.body.lat).not.toBe(REQUEST_LAT);
    expect(unrelatedBeforeClaim.body.lng).not.toBe(REQUEST_LNG);

    const claim = await claimAs("newHelper", id);
    expect(claim.status).toBe(200);
    expect(claim.body).toMatchObject({ status: "claimed", helper_id: actors.newHelper.id, lat: REQUEST_LAT, lng: REQUEST_LNG });
    const formerAfterClaim = await detailAs("formerHelper", id);
    expect(formerAfterClaim.status).toBe(200);
    expect(formerAfterClaim.body.lat).not.toBe(REQUEST_LAT);
    expect(formerAfterClaim.body.lng).not.toBe(REQUEST_LNG);
    const assignedAfterClaim = await detailAs("newHelper", id);
    expect(assignedAfterClaim.body.lat).toBe(REQUEST_LAT);
    expect(assignedAfterClaim.body.lng).toBe(REQUEST_LNG);

    const dispatchRows = await waitForDispatchRows(id, 3);
    expect(dispatchRows.every((event) => !event.audience_user_ids.includes(actors.formerHelper.id))).toBe(true);
    expect(dispatchRows.every((event) => !event.audience_user_ids.includes(actors.unrelated.id))).toBe(true);
    expect(dispatchRows.some((event) => event.audience_user_ids.includes(actors.newHelper.id))).toBe(true);
    for (const event of dispatchRows) {
      const serialized = JSON.stringify(event.payload);
      expect(serialized).not.toContain(String(REQUEST_LAT));
      expect(serialized).not.toContain(String(REQUEST_LNG));
      expect(serialized).not.toContain("arrival_lat");
      expect(serialized).not.toContain("arrival_lng");
    }

    expect(sendPushToUser.mock.calls.map(([userId]) => userId)).toEqual([actors.requester.id, actors.requester.id]);
    expect(sendPushToNearbyHelpers).toHaveBeenCalledTimes(1);
    expect(sendPushToNearbyHelpers.mock.calls[0]?.[4]).toBe(actors.formerHelper.id);
    const nearbyPayload = sendPushToNearbyHelpers.mock.calls[0]?.[3];
    expect(JSON.stringify(nearbyPayload)).not.toContain(String(REQUEST_LAT));
    expect(JSON.stringify(nearbyPayload)).not.toContain(String(REQUEST_LNG));
  }, 30_000);

  it("settles a requester-selected full cancellation once across duplicate API retries", async () => {
    const { id } = await createRequest({ status: "claimed" });
    expect((await releaseAs("formerHelper", id)).status).toBe(200);

    const cancelled = await chooseAs("requester", id, "cancel");
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");
    const state = await getRequestState(id);
    expect(state).toMatchObject({ status: "cancelled", helper_id: null });
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(refundCreate.mock.calls[0]?.[0]).toMatchObject({
      payment_intent: paymentIntentByRequestId.get(id),
    });
    expect(refundCreate.mock.calls[0]?.[0]).not.toHaveProperty("amount");
    expect(refundCreate.mock.calls[0]?.[1].idempotencyKey).toContain(`request-refund:${id}:`);
    expect(await getSettlement(id)).toMatchObject({
      status: "settled",
      requester_refund_cents: 4_000,
      helper_payout_cents: 0,
      travel_reimbursement_cents: 0,
    });
    expect((await claimAs("newHelper", id)).status).toBe(409);

    const retry = await chooseAs("requester", id, "cancel");
    expect(retry.status).toBe(200);
    expect(retry.body.idempotent).toBe(true);
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(await getSettlement(id)).toMatchObject({ status: "settled", requester_refund_cents: 4_000 });
    expect(sendPushToUser.mock.calls.map(([userId]) => userId)).toEqual([actors.requester.id, actors.formerHelper.id]);
  }, 20_000);

  it("auto-cancels and fully refunds an unanswered five-minute choice exactly once", async () => {
    const { id } = await createRequest({ status: "claimed" });
    expect((await releaseAs("formerHelper", id)).status).toBe(200);
    const deadline = new Date(String((await getRequestState(id)).cancel_choice_deadline));
    const controlledNow = new Date(deadline.getTime() + 2_000);
    sendPushToUser.mockClear();

    await processCancellationLifecycle(controlledNow);
    expect(await getRequestState(id)).toMatchObject({ status: "cancelled", helper_id: null });
    expect(await getSettlement(id)).toMatchObject({
      status: "settled",
      requester_refund_cents: 4_000,
      helper_payout_cents: 0,
    });
    expect((await claimAs("newHelper", id)).status).toBe(409);
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(sendPushToUser.mock.calls.map(([userId]) => userId).sort()).toEqual([actors.formerHelper.id, actors.requester.id].sort());

    const notifications = sendPushToUser.mock.calls.length;
    await processCancellationLifecycle(controlledNow);
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(sendPushToUser).toHaveBeenCalledTimes(notifications);
  }, 20_000);

  it("auto-cancels and fully refunds an expired 15-minute rematch exactly once", async () => {
    const { id } = await createRequest({ status: "claimed" });
    expect((await releaseAs("formerHelper", id)).status).toBe(200);
    expect((await chooseAs("requester", id, "rematch")).status).toBe(200);
    const deadline = new Date(String((await getRequestState(id)).rematch_deadline));
    const repeatChoice = await chooseAs("requester", id, "rematch");
    expect(repeatChoice.status).toBe(200);
    expect(repeatChoice.body.idempotent).toBe(true);
    expect(sendPushToNearbyHelpers).toHaveBeenCalledTimes(1);

    const controlledNow = new Date(deadline.getTime() + 2_000);
    sendPushToUser.mockClear();
    await processCancellationLifecycle(controlledNow);
    expect(await getRequestState(id)).toMatchObject({ status: "cancelled", helper_id: null });
    expect(await getSettlement(id)).toMatchObject({
      status: "settled",
      requester_refund_cents: 4_000,
      helper_payout_cents: 0,
    });
    expect((await claimAs("newHelper", id)).status).toBe(409);
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(sendPushToUser.mock.calls.map(([userId]) => userId).sort()).toEqual([actors.formerHelper.id, actors.requester.id].sort());

    const notifications = sendPushToUser.mock.calls.length;
    await processCancellationLifecycle(controlledNow);
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(sendPushToUser).toHaveBeenCalledTimes(notifications);
  }, 20_000);

  it("rejects signed-out and unrelated forged release or choice attempts", async () => {
    const { id } = await createRequest({ status: "claimed" });
    const signedOutRelease = await request(app).post(`/api/requests/${id}/cancel`).send({ helper_id: actors.formerHelper.id });
    expect(signedOutRelease.status).toBe(401);

    const forgedRelease = await releaseAs("unrelated", id);
    expect(forgedRelease.status).toBe(403);
    expect((await getRequestState(id)).status).toBe("claimed");
    expect(refundCreate).not.toHaveBeenCalled();

    expect((await releaseAs("formerHelper", id)).status).toBe(200);
    const forgedChoice = await chooseAs("unrelated", id, "cancel", { requester_id: actors.requester.id });
    expect(forgedChoice.status).toBe(403);
    expect((await getRequestState(id)).status).toBe("helper_cancelled_pending_choice");
    expect(refundCreate).not.toHaveBeenCalled();
  }, 20_000);
});
