import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import express from "express";
import request from "supertest";
import { pool } from "@workspace/db";
import { parseAuth, signTokenById } from "../middlewares/auth";
import requestsRouter from "../routes/requests";

const integrationEnabled = process.env.REQUEST_CLAIM_RACE_RUNTIME_TEST === "1";
const suite = integrationEnabled ? describe : describe.skip;
const REQUEST_LAT = 32.7767;
const REQUEST_LNG = -96.797;
const HELPER_LAT = 32.78;
const HELPER_LNG = -96.8;

type SyntheticActor = { id: number; token: string };
type SideEffectCounts = { dispatchEvents: number; payments: number; notifications: number };

suite("synthetic request claim race and retry runtime", () => {
  const app = express();
  const actors: Record<string, SyntheticActor> = {};
  const requestIds: number[] = [];
  const marker = `SYNTHETIC_CLAIM_RACE_${randomUUID()}`;
  let hubId = 0;

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", requestsRouter);

  async function createActor(key: string, helper = false): Promise<void> {
    const email = `${marker.toLowerCase()}-${key}@test.invalid`;
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users
         (name, email, approval_status, helper_status, helper_mode_active, is_helper,
          is_suspended, deletion_status, is_disposable_test_account, lat, lng)
       VALUES ($1, $2, 'approved', $3, $4, $5, false, 'active', true, $6, $7)
       RETURNING id`,
      [
        `${marker} ${key}`,
        email,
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

  async function createRequest(status = "open"): Promise<number> {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO help_requests
         (title, description, category, urgency, status, payment_type, requester_id,
          lat, lng, hub_id, moderation_status)
       VALUES ($1, 'Synthetic claim race fixture', 'errands', 'medium', $2, 'goodwill',
               $3, $4, $5, $6, 'approved')
       RETURNING id`,
      [
        `${marker} ${status}`,
        status,
        actors.requester.id,
        REQUEST_LAT,
        REQUEST_LNG,
        hubId,
      ],
    );
    const id = rows[0].id;
    requestIds.push(id);
    return id;
  }

  function claimAs(actorKey: string, requestId: number, body: Record<string, unknown> = {}) {
    return request(app)
      .post(`/api/requests/${requestId}/claim`)
      .set("Authorization", `Bearer ${actors[actorKey].token}`)
      .send(body);
  }

  async function sideEffectCounts(requestId: number): Promise<SideEffectCounts> {
    const [events, payments, notifications] = await Promise.all([
      pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
           FROM realtime_event_log
          WHERE event_type = 'request.status_changed' AND entity_id = $1`,
        [String(requestId)],
      ),
      pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM payment_transactions WHERE request_id = $1",
        [requestId],
      ),
      pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM message_notifications WHERE user_id = ANY($1::int[])",
        [Object.values(actors).map((actor) => actor.id)],
      ),
    ]);
    return {
      dispatchEvents: Number(events.rows[0]?.count ?? 0),
      payments: Number(payments.rows[0]?.count ?? 0),
      notifications: Number(notifications.rows[0]?.count ?? 0),
    };
  }

  async function waitForStableDispatchEventCount(requestId: number): Promise<number> {
    let previous = -1;
    let stableReads = 0;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const current = (await sideEffectCounts(requestId)).dispatchEvents;
      if (current === previous) stableReads += 1;
      else {
        previous = current;
        stableReads = 0;
      }
      if (stableReads >= 2) return current;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error(`Dispatch event count did not settle for synthetic request ${requestId}.`);
  }

  beforeAll(async () => {
    const { rows: databaseRows } = await pool.query<{
      database_name: string;
      address: string;
      port: number;
    }>(
      "SELECT current_database() AS database_name, host(inet_server_addr()) AS address, inet_server_port() AS port",
    );
    if (!/^niakofa_claim_race_test_[A-Za-z0-9_]+$/.test(databaseRows[0]?.database_name ?? "")
      || databaseRows[0]?.address !== "127.0.0.1"
      || !Number.isInteger(databaseRows[0]?.port)) {
      throw new Error("Claim race runtime tests require an isolated loopback niakofa_claim_race_test_* database.");
    }

    const { rows: hubs } = await pool.query<{ id: number }>(
      `INSERT INTO diaspora_hubs (name, region_label, lat, lng, status)
       VALUES ($1, 'Synthetic claim-race test region', $2, $3, 'pending')
       RETURNING id`,
      [`${marker}_hub`, REQUEST_LAT, REQUEST_LNG],
    );
    hubId = hubs[0].id;

    await createActor("requester");
    await createActor("helperA", true);
    await createActor("helperB", true);
  }, 30_000);

  afterAll(async () => {
    const ids = Object.values(actors).map((actor) => actor.id);
    if (requestIds.length) {
      const entityIds = requestIds.map(String);
      await pool.query(
        "DELETE FROM realtime_event_log WHERE entity_id = ANY($1::text[])",
        [entityIds],
      );
      await pool.query(
        "DELETE FROM payment_transactions WHERE request_id = ANY($1::int[])",
        [requestIds],
      );
      await pool.query(
        "DELETE FROM help_requests WHERE id = ANY($1::int[])",
        [requestIds],
      );
    }
    if (hubId) await pool.query("DELETE FROM diaspora_hubs WHERE id = $1", [hubId]);
    if (ids.length) {
      await pool.query(
        "DELETE FROM message_notifications WHERE user_id = ANY($1::int[])",
        [ids],
      );
      await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [ids]);
    }
    await pool.end();
  }, 30_000);

  it("allows only one of two concurrent helpers to claim the open request", async () => {
    const requestId = await createRequest();
    const before = await sideEffectCounts(requestId);

    const results = await Promise.all([
      claimAs("helperA", requestId),
      claimAs("helperB", requestId),
    ]);
    const winners = results.filter((result) => result.status === 200);
    const conflicts = results.filter((result) => result.status === 409);

    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].body.error).toMatch(/already claimed|not found/i);

    const { rows } = await pool.query<{
      status: string;
      helper_id: number | null;
      claimed_at: Date | null;
      travel_authorization_status: string;
      travel_authorization_intent_id: string | null;
    }>(
      `SELECT status, helper_id, claimed_at, travel_authorization_status,
              travel_authorization_intent_id
         FROM help_requests WHERE id = $1`,
      [requestId],
    );
    expect(rows[0]?.status).toBe("claimed");
    expect([actors.helperA.id, actors.helperB.id]).toContain(rows[0]?.helper_id);
    expect(rows[0]?.claimed_at).toBeTruthy();
    expect(winners[0].body.helper_id).toBe(rows[0]?.helper_id);
    expect(rows[0]?.travel_authorization_status).toBe("not_required");
    expect(rows[0]?.travel_authorization_intent_id).toBeNull();

    expect(await waitForStableDispatchEventCount(requestId)).toBe(1);
    const after = await sideEffectCounts(requestId);
    expect(after.dispatchEvents - before.dispatchEvents).toBe(1);
    expect(after.payments - before.payments).toBe(0);
    expect(after.notifications - before.notifications).toBe(0);
  }, 20_000);

  it("makes same-helper retries idempotent without duplicate events or payment effects", async () => {
    const requestId = await createRequest();
    const before = await sideEffectCounts(requestId);

    const first = await claimAs("helperA", requestId);
    expect(first.status).toBe(200);
    expect(first.body.helper_id).toBe(actors.helperA.id);
    expect(await waitForStableDispatchEventCount(requestId)).toBe(1);

    const retry = await claimAs("helperA", requestId, { helper_id: actors.helperB.id });
    expect(retry.status).toBe(200);
    expect(retry.body.helper_id).toBe(actors.helperA.id);
    expect(await waitForStableDispatchEventCount(requestId)).toBe(1);

    const after = await sideEffectCounts(requestId);
    expect(after.dispatchEvents - before.dispatchEvents).toBe(1);
    expect(after.payments - before.payments).toBe(0);
    expect(after.notifications - before.notifications).toBe(0);
  }, 20_000);

  it("rejects terminal, malformed, and unknown request IDs without side effects", async () => {
    for (const status of ["cancelled", "completed", "expired"]) {
      const requestId = await createRequest(status);
      const before = await sideEffectCounts(requestId);
      const result = await claimAs("helperA", requestId);
      expect(result.status).toBe(409);
      expect(result.body.error).toMatch(/already claimed|not found/i);
      expect(await waitForStableDispatchEventCount(requestId)).toBe(0);
      expect(await sideEffectCounts(requestId)).toEqual(before);
    }

    const { rows: candidateRows } = await pool.query<{ id: number }>(
      "SELECT COALESCE(MAX(id), 0) + 100000 AS id FROM help_requests",
    );
    const nonexistentId = Number(candidateRows[0].id);
    const unknown = await claimAs("helperB", nonexistentId, {
      request_id: requestIds[0],
      helper_id: actors.helperA.id,
    });
    expect(unknown.status).toBe(409);
    expect(unknown.body.error).toMatch(/already claimed|not found/i);

    const malformed = await request(app)
      .post("/api/requests/not-a-number/claim")
      .set("Authorization", `Bearer ${actors.helperB.token}`)
      .send({});
    expect(malformed.status).toBe(400);
  }, 20_000);

  it("ignores forged actor and request IDs in the body", async () => {
    const targetId = await createRequest();
    const untouchedId = await createRequest();
    const response = await claimAs("helperA", targetId, {
      helper_id: actors.helperB.id,
      request_id: untouchedId,
    });

    expect(response.status).toBe(200);
    expect(response.body.helper_id).toBe(actors.helperA.id);
    const { rows } = await pool.query<{ id: number; status: string; helper_id: number | null }>(
      "SELECT id, status, helper_id FROM help_requests WHERE id = ANY($1::int[]) ORDER BY id",
      [[targetId, untouchedId]],
    );
    const target = rows.find((row) => row.id === targetId);
    const untouched = rows.find((row) => row.id === untouchedId);
    expect(target).toMatchObject({ status: "claimed", helper_id: actors.helperA.id });
    expect(untouched).toMatchObject({ status: "open", helper_id: null });
    expect(await waitForStableDispatchEventCount(targetId)).toBe(1);
    expect(await waitForStableDispatchEventCount(untouchedId)).toBe(0);
  }, 20_000);
});
