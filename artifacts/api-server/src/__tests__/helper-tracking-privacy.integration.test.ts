import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import WebSocket from "ws";
import { pool } from "@workspace/db";
import { broadcast, sendToUsers, initWebSocketServer, stopHeartbeat } from "../lib/ws-hub";
import { logger } from "../lib/logger";
import { parseAuth, signTokenById } from "../middlewares/auth";
import { exactLocationTargets } from "../lib/helper-tracking";
import { fuzzRequestCoordinates } from "../lib/request-location";
import usersRouter from "../routes/users";
import requestsRouter from "../routes/requests";
import realtimeEventsRouter from "../routes/realtime-events";
import gratitudeRouter from "../routes/gratitude";

const integrationEnabled = process.env.HELPER_TRACKING_PRIVACY_RUNTIME_TEST === "1";
const suite = integrationEnabled ? describe : describe.skip;
const HELPER_LAT = 37.12345;
const HELPER_LNG = -96.65432;
const EMERGENCY_REQUEST_LAT = 34.76543;
const EMERGENCY_REQUEST_LNG = -91.23456;

type CapturedEvent = { type?: string; payload?: Record<string, unknown> };
type SyntheticSocket = { socket: WebSocket; events: CapturedEvent[] };

function waitUntil(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - started >= timeoutMs) return reject(new Error("Timed out waiting for synthetic WebSocket event"));
      setTimeout(check, 10);
    };
    check();
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const radians = Math.PI / 180;
  const dLat = (lat2 - lat1) * radians;
  const dLng = (lng2 - lng1) * radians;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function exactCoordinateFieldPattern(field: string, value: number): RegExp {
  const escapedValue = String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`"${field}":${escapedValue}(?=[,}])`);
}

function expectNoSerializedExactLocation(serialized: string, lat: number, lng: number): void {
  expect(serialized).not.toMatch(exactCoordinateFieldPattern("lat", lat));
  expect(serialized).not.toMatch(exactCoordinateFieldPattern("lng", lng));
}

function openSocket(url: string, userId?: number, token?: string): Promise<SyntheticSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const events: CapturedEvent[] = [];
    socket.on("message", (raw) => {
      try {
        events.push(JSON.parse(raw.toString()) as CapturedEvent);
      } catch {
        // Ignore non-JSON frames; privacy assertions inspect serialized app events.
      }
    });
    socket.once("error", reject);
    socket.once("open", () => {
      if (userId !== undefined && token) {
        socket.send(JSON.stringify({ type: "register", payload: { userId, token } }));
      }
      void waitUntil(() => events.some((event) => event.type === "connected"))
        .then(() => userId === undefined
          ? undefined
          : waitUntil((() => events.some((event) =>
            event.type === "presence_update" && event.payload?.user_id === userId
          ))))
        .then(() => resolve({ socket, events }))
        .catch(reject);
    });
  });
}

async function withoutExternalFetch<T>(run: () => Promise<T>): Promise<T> {
  const priorFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("Synthetic test blocks external geocoding.");
  }) as typeof globalThis.fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = priorFetch;
  }
}

suite("synthetic helper tracking runtime privacy", () => {
  const app = express();
  let server: Server | undefined;
  let socketUrl = "";
  let websocketServer: ReturnType<typeof initWebSocketServer> | undefined;
  const users: Record<string, number> = {};
  const tokens: Record<string, string> = {};
  const requestIds: number[] = [];
  const gratitudeIds: number[] = [];
  const emergencyRequestIds: Record<string, number> = {};
  let emergencyRequestId: number;
  const sockets: SyntheticSocket[] = [];

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", usersRouter);
  app.use("/api", requestsRouter);
  app.use("/api", realtimeEventsRouter);
  app.use("/api", gratitudeRouter);

  async function createUser(
    key: string,
    approvalStatus: "approved" | "pending",
    isSuspended = false,
    helper = false,
  ): Promise<number> {
    const email = `tracking-privacy-${key}-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid`;
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users
         (name, email, approval_status, helper_status, helper_mode_active, is_helper,
           is_suspended, deletion_status, is_disposable_test_account)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', true)
       RETURNING id`,
      [
        `Synthetic tracking ${key}`,
        email,
        approvalStatus,
        helper ? "approved" : "offline",
        helper,
        helper,
        isSuspended,
      ],
    );
    const id = rows[0].id;
    users[key] = id;
    tokens[key] = signTokenById(id, 0);
    return id;
  }

  async function createRequest(requesterId: number, status: string): Promise<number> {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO help_requests
         (title, requester_id, helper_id, status, lat, lng, arrival_lat, arrival_lng)
       VALUES ('Synthetic helper-tracking privacy request', $1, $2, $3, 35.5, -96.5, $4, $5)
       RETURNING id`,
      [requesterId, users.helper, status, HELPER_LAT, HELPER_LNG],
    );
    requestIds.push(rows[0].id);
    return rows[0].id;
  }

  async function createEmergencyRequest(
    requesterId: number,
    status = "open",
    helperId: number | null = null,
  ): Promise<number> {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO help_requests (title, requester_id, helper_id, status, urgency, lat, lng)
       VALUES ('Synthetic emergency privacy reproduction', $1, $2, $3, 'emergency', $4, $5)
       RETURNING id`,
      [requesterId, helperId, status, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG],
    );
    requestIds.push(rows[0].id);
    return rows[0].id;
  }

  async function connect(key: string): Promise<SyntheticSocket> {
    const client = await openSocket(socketUrl, users[key], tokens[key]);
    sockets.push(client);
    return client;
  }

  beforeAll(async () => {
    const { rows } = await pool.query<{ database_name: string; address: string; port: number }>(
      "SELECT current_database() AS database_name, host(inet_server_addr()) AS address, inet_server_port() AS port",
    );
    if (rows[0]?.database_name !== "niakofa_dev"
      || rows[0]?.address !== "127.0.0.1"
      || rows[0]?.port !== 55432) {
      throw new Error("Helper tracking runtime test is restricted to local niakofa_dev on 127.0.0.1:55432.");
    }

    await createUser("helper", "approved", false, true);
    await createUser("requester", "approved");
    await createUser("unapproved", "pending");
    await createUser("unrelated", "approved");
    await createUser("suspended", "approved", true);
    await createUser("emergencyHelper", "approved", false, true);
    await createUser("admin", "approved");
    await pool.query("UPDATE users SET is_admin = true WHERE id = $1", [users.admin]);

    await createRequest(users.requester, "claimed");
    await createRequest(users.requester, "en_route");
    await createRequest(users.unapproved, "claimed");
    await createRequest(users.suspended, "arrived");
    await createRequest(users.requester, "cancelled");
    await createRequest(users.requester, "completed");
    emergencyRequestId = await createEmergencyRequest(users.requester);
    emergencyRequestIds.claimed = await createEmergencyRequest(users.requester, "claimed", users.emergencyHelper);
    emergencyRequestIds.en_route = await createEmergencyRequest(users.requester, "en_route", users.emergencyHelper);
    emergencyRequestIds.arrived = await createEmergencyRequest(users.requester, "arrived", users.emergencyHelper);
    emergencyRequestIds.cancelled = await createEmergencyRequest(users.requester, "cancelled", users.emergencyHelper);
    emergencyRequestIds.completed = await createEmergencyRequest(users.requester, "completed", users.emergencyHelper);
    emergencyRequestIds.expired = await createEmergencyRequest(users.requester, "expired", users.emergencyHelper);
    emergencyRequestIds.unapproved_helper = await createEmergencyRequest(users.requester, "claimed", users.unapproved);
    emergencyRequestIds.suspended_helper = await createEmergencyRequest(users.requester, "claimed", users.suspended);

    server = createServer(app);
    websocketServer = initWebSocketServer(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as AddressInfo;
    socketUrl = `ws://127.0.0.1:${address.port}/ws`;
  }, 30_000);

  afterAll(async () => {
    for (const client of sockets) client.socket.terminate();
    stopHeartbeat();
    const runningWebSocketServer = websocketServer;
    if (runningWebSocketServer) {
      await new Promise<void>((resolve) => runningWebSocketServer.close(() => resolve()));
    }
    const runningServer = server;
    if (runningServer?.listening) await new Promise<void>((resolve) => runningServer.close(() => resolve()));
    if (requestIds.length) {
      await pool.query(
        `DELETE FROM realtime_event_log
         WHERE payload->>'id' = ANY($1::text[])
            OR payload->>'request_id' = ANY($1::text[])
            OR audience_user_ids && $2::int[]`,
        [requestIds.map(String), Object.values(users)],
      );
    }
    if (gratitudeIds.length) {
      await pool.query("DELETE FROM gratitude_likes WHERE post_id = ANY($1::int[])", [gratitudeIds]);
      await pool.query("DELETE FROM gratitude_posts WHERE id = ANY($1::int[])", [gratitudeIds]);
    }
    if (requestIds.length) {
      await pool.query("DELETE FROM help_requests WHERE id = ANY($1::int[])", [requestIds]);
    }
    const userIds = Object.values(users);
    if (userIds.length) {
      await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [userIds]);
    }
    await pool.end();
    jest.restoreAllMocks();
  }, 20_000);

  it("keeps emergency discovery, targeted sends, and replay approximate", async () => {
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    const publicNearby = await request(app)
      .get("/api/requests/nearby")
      .query({ lat: EMERGENCY_REQUEST_LAT, lng: EMERGENCY_REQUEST_LNG, radius_miles: 1 });
    expect(publicNearby.status).toBe(200);
    const publicEmergency = publicNearby.body.find((row: { id: number }) => row.id === emergencyRequestId);
    expect(publicEmergency.urgency).toBe("emergency");
    expect(publicEmergency.lat).not.toBe(EMERGENCY_REQUEST_LAT);
    expect(publicEmergency.lng).not.toBe(EMERGENCY_REQUEST_LNG);
    expect(publicEmergency.distance_miles).toBeGreaterThan(0);
    expect(publicEmergency.distance_miles).toBeCloseTo(
      haversineMiles(EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG, publicEmergency.lat, publicEmergency.lng),
      8,
    );
    expect(publicEmergency.estimated_duration_min).toBe(Math.round(publicEmergency.distance_miles * 3));
    expectNoSerializedExactLocation(publicNearby.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    const unapprovedList = await request(app)
      .get("/api/requests")
      .query({ status: "open" })
      .set("Authorization", `Bearer ${tokens.unapproved}`);
    expect(unapprovedList.status).toBe(200);
    const unapprovedEmergency = unapprovedList.body.find((row: { id: number }) => row.id === emergencyRequestId);
    expect(unapprovedEmergency.lat).not.toBe(EMERGENCY_REQUEST_LAT);
    expect(unapprovedEmergency.lng).not.toBe(EMERGENCY_REQUEST_LNG);
    expectNoSerializedExactLocation(unapprovedList.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    const approximatePoint = fuzzRequestCoordinates(
      EMERGENCY_REQUEST_LAT,
      EMERGENCY_REQUEST_LNG,
      emergencyRequestId,
      "emergency",
    );
    const approximateDistance = haversineMiles(
      EMERGENCY_REQUEST_LAT,
      EMERGENCY_REQUEST_LNG,
      approximatePoint.lat,
      approximatePoint.lng,
    );
    expect(approximateDistance).toBeGreaterThan(0);
    const narrowRadiusList = await request(app)
      .get("/api/requests")
      .query({
        status: "open",
        lat: EMERGENCY_REQUEST_LAT,
        lng: EMERGENCY_REQUEST_LNG,
        radius_miles: approximateDistance / 2,
      })
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(narrowRadiusList.status).toBe(200);
    expect(narrowRadiusList.body.some((row: { id: number }) => row.id === emergencyRequestId)).toBe(false);

    const approximateRadiusList = await request(app)
      .get("/api/requests")
      .query({
        status: "open",
        lat: EMERGENCY_REQUEST_LAT,
        lng: EMERGENCY_REQUEST_LNG,
        radius_miles: approximateDistance + 0.05,
      })
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    const approximateListItem = approximateRadiusList.body.find((row: { id: number }) => row.id === emergencyRequestId);
    expect(approximateListItem).toMatchObject(approximatePoint);

    const unapprovedSocket = await connect("unapproved");
    await broadcast({
      type: "request_updated",
      payload: {
        id: emergencyRequestId,
        requester_id: users.requester,
        helper_id: null,
        status: "open",
        urgency: "emergency",
        lat: EMERGENCY_REQUEST_LAT,
        lng: EMERGENCY_REQUEST_LNG,
      },
    });
    await waitUntil(() => unapprovedSocket.events.some((event) =>
      event.type === "request_updated" && event.payload?.id === emergencyRequestId
    ));
    const serializedBroadcast = JSON.stringify(
      unapprovedSocket.events.filter((event) => event.type === "request_updated"),
    );
    expectNoSerializedExactLocation(serializedBroadcast, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    await broadcast({
      type: "helper_online",
      payload: {
        id: users.helper,
        name: "Synthetic helper",
        lat: EMERGENCY_REQUEST_LAT,
        lng: EMERGENCY_REQUEST_LNG,
      },
    });
    await broadcast({
      type: "helper_offline",
      payload: {
        id: users.helper,
        name: "Synthetic helper",
        lat: EMERGENCY_REQUEST_LAT,
        lng: EMERGENCY_REQUEST_LNG,
      },
    });
    await waitUntil(() => unapprovedSocket.events.some((event) => event.type === "helper_online")
      && unapprovedSocket.events.some((event) => event.type === "helper_offline"));
    const serializedPresence = JSON.stringify(
      unapprovedSocket.events.filter((event) => event.type === "helper_online" || event.type === "helper_offline"),
    );
    expectNoSerializedExactLocation(serializedPresence, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);
    expect(serializedPresence).not.toContain("Synthetic helper");
    unapprovedSocket.socket.terminate();
    await wait(2100);

    const helperSocket = await connect("helper");
    await sendToUsers([users.helper], {
      type: "request_updated",
      payload: {
        id: emergencyRequestId,
        requester_id: users.requester,
        helper_id: null,
        status: "open",
        urgency: "emergency",
        lat: EMERGENCY_REQUEST_LAT,
        lng: EMERGENCY_REQUEST_LNG,
      },
    });
    await waitUntil(() => helperSocket.events.some((event) =>
      event.type === "request_updated" && event.payload?.id === emergencyRequestId
    ));
    const serializedTargeted = JSON.stringify(
      helperSocket.events.filter((event) => event.type === "request_updated"),
    );
    expectNoSerializedExactLocation(serializedTargeted, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    const replay = await request(app)
      .get("/api/realtime/events")
      .set("Authorization", `Bearer ${tokens.helper}`);
    expect(replay.status).toBe(200);
    const replayedEmergency = replay.body.events.find((event: { payload?: { id?: number } }) =>
      event.payload?.id === emergencyRequestId
    );
    expect(replayedEmergency).toBeDefined();
    expectNoSerializedExactLocation(JSON.stringify(replayedEmergency), EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    const serializedGeospatialLog = JSON.stringify(warnSpy.mock.calls);
    expect(serializedGeospatialLog).not.toContain(String(EMERGENCY_REQUEST_LAT));
    expect(serializedGeospatialLog).not.toContain(String(EMERGENCY_REQUEST_LNG));
    warnSpy.mockRestore();
    helperSocket.socket.terminate();
    await wait(2100);

    const reconnectedHelper = await connect("helper");
    await wait(50);
    expect(reconnectedHelper.events.some((event) =>
      event.type === "request_updated" && event.payload?.id === emergencyRequestId
    )).toBe(false);
    expectNoSerializedExactLocation(
      JSON.stringify(reconnectedHelper.events),
      EMERGENCY_REQUEST_LAT,
      EMERGENCY_REQUEST_LNG,
    );
    reconnectedHelper.socket.terminate();
    await wait(2100);
  });

  it("gates HTTP emergency coordinates by requester, admin, and active matched helper", async () => {
    const signedOut = await request(app).get(`/api/requests/${emergencyRequestIds.claimed}`);
    expect(signedOut.status).toBe(401);
    expect(signedOut.text).not.toContain(String(EMERGENCY_REQUEST_LAT));
    expect(signedOut.text).not.toContain(String(EMERGENCY_REQUEST_LNG));

    const unrelated = await request(app)
      .get(`/api/requests/${emergencyRequestIds.claimed}`)
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(unrelated.status).toBe(200);
    expectNoSerializedExactLocation(unrelated.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    const unapprovedMatched = await request(app)
      .get(`/api/requests/${emergencyRequestIds.unapproved_helper}`)
      .set("Authorization", `Bearer ${tokens.unapproved}`);
    expect(unapprovedMatched.status).toBe(200);
    expectNoSerializedExactLocation(unapprovedMatched.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    const suspendedMatched = await request(app)
      .get(`/api/requests/${emergencyRequestIds.suspended_helper}`)
      .set("Authorization", `Bearer ${tokens.suspended}`);
    expect([200, 401, 403]).toContain(suspendedMatched.status);
    expectNoSerializedExactLocation(suspendedMatched.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    for (const status of ["cancelled", "completed", "expired"]) {
      const terminal = await request(app)
        .get(`/api/requests/${emergencyRequestIds[status]}`)
        .set("Authorization", `Bearer ${tokens.emergencyHelper}`);
      expect(terminal.status).toBe(200);
      expectNoSerializedExactLocation(terminal.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);
    }

    for (const status of ["claimed", "en_route", "arrived"] as const) {
      const matched = await request(app)
        .get(`/api/requests/${emergencyRequestIds[status]}`)
        .set("Authorization", `Bearer ${tokens.emergencyHelper}`);
      expect(matched.status).toBe(200);
      expect(matched.body).toMatchObject({
        status,
        urgency: "emergency",
        lat: EMERGENCY_REQUEST_LAT,
        lng: EMERGENCY_REQUEST_LNG,
      });
    }

    const requester = await request(app)
      .get(`/api/requests/${emergencyRequestId}`)
      .set("Authorization", `Bearer ${tokens.requester}`);
    expect(requester.status).toBe(200);
    expect(requester.body).not.toHaveProperty("requester_goodwill_score");
    expect(requester.body).toMatchObject({
      requester_id: users.requester,
      urgency: "emergency",
      lat: EMERGENCY_REQUEST_LAT,
      lng: EMERGENCY_REQUEST_LNG,
    });
    const publicHelperProfile = await request(app)
      .get(`/api/users/${users.helper}/public`)
      .set("Authorization", `Bearer ${tokens.requester}`);
    expect(publicHelperProfile.status).toBe(200);
    expect(publicHelperProfile.body).not.toHaveProperty("goodwill_score");
    const requesterList = await request(app)
      .get("/api/requests")
      .query({ status: "open" })
      .set("Authorization", `Bearer ${tokens.requester}`);
    const requesterListItem = requesterList.body.find((row: { id: number }) => row.id === emergencyRequestId);
    expect(requesterListItem).toMatchObject({
      lat: EMERGENCY_REQUEST_LAT,
      lng: EMERGENCY_REQUEST_LNG,
    });

    const activeHelperList = await request(app)
      .get("/api/requests")
      .query({ status: "claimed" })
      .set("Authorization", `Bearer ${tokens.emergencyHelper}`);
    const activeHelperListItem = activeHelperList.body.find((row: { id: number }) =>
      row.id === emergencyRequestIds.claimed
    );
    expect(activeHelperListItem).toMatchObject({
      lat: EMERGENCY_REQUEST_LAT,
      lng: EMERGENCY_REQUEST_LNG,
    });

    const admin = await request(app)
      .get(`/api/requests/${emergencyRequestId}`)
      .set("Authorization", `Bearer ${tokens.admin}`);
    expect(admin.status).toBe(200);
    expect(admin.body).toMatchObject({
      urgency: "emergency",
      lat: EMERGENCY_REQUEST_LAT,
      lng: EMERGENCY_REQUEST_LNG,
    });
  });

  it("delivers exact fixes only to the approved requester of each active matched request", async () => {
    const requester = await connect("requester");
    await wait(2100);
    const unapproved = await connect("unapproved");
    await wait(2100);
    const unrelated = await connect("unrelated");
    await wait(2100);
    const suspended = await connect("suspended");
    await wait(2100);
    const signedOut = await openSocket(socketUrl);
    sockets.push(signedOut);

    const { rows: databaseMatches } = await pool.query<{
      id: number;
      requester_id: number;
      helper_id: number;
      status: string;
      requester_approval_status: string;
      requester_is_suspended: boolean;
      requester_deletion_status: string;
    }>(
      `SELECT r.id, r.requester_id, r.helper_id, r.status,
              requester.approval_status AS requester_approval_status,
              requester.is_suspended AS requester_is_suspended,
              requester.deletion_status AS requester_deletion_status
       FROM help_requests r
       JOIN users requester ON requester.id = r.requester_id
       WHERE r.helper_id = $1 AND r.status = ANY($2::help_request_status[])`,
      [users.helper, ["claimed", "en_route", "arrived"]],
    );
    expect(exactLocationTargets({
      id: users.helper,
      approval_status: "approved",
      helper_status: "approved",
      helper_mode_active: true,
      is_suspended: false,
      deletion_status: "active",
    }, databaseMatches)).toHaveLength(2);

    // Clients cannot choose a room or cause the server to echo a forged
    // helper_location frame by sending their own request/helper IDs.
    unrelated.socket.send(JSON.stringify({
      type: "helper_location",
      payload: { request_id: 99999999, id: users.helper, lat: HELPER_LAT, lng: HELPER_LNG },
    }));

    const warnSpy = jest.spyOn(logger, "warn");
    const response = await withoutExternalFetch(() => request(app)
      .patch(`/api/users/${users.helper}/location`)
      .set("Authorization", `Bearer ${tokens.helper}`)
      .send({ lat: HELPER_LAT, lng: HELPER_LNG, heading: 91 }));

    expect(response.status).toBe(200);
    expect(response.body.lat).toBe(HELPER_LAT);
    expect(response.body.lng).toBe(HELPER_LNG);
    await waitUntil(() => requester.events.filter((event) => event.type === "helper_location").length === 2);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const exactFrames = requester.events.filter((event) => event.type === "helper_location");
    expect(new Set(exactFrames.map((event) => event.payload?.request_id))).toEqual(new Set(requestIds.slice(0, 2)));
    expect(new Set(exactFrames.map((event) => event.payload?.request_id)).size).toBe(2);
    for (const event of exactFrames) {
      expect(event.payload).toMatchObject({ id: users.helper, lat: HELPER_LAT, lng: HELPER_LNG });
    }
    for (const recipient of [unapproved, unrelated, suspended, signedOut]) {
      const serialized = JSON.stringify(recipient.events);
      expect(recipient.events.some((event) => event.type === "helper_location")).toBe(false);
      expect(serialized).not.toContain(String(HELPER_LAT));
      expect(serialized).not.toContain(String(HELPER_LNG));
    }
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(String(HELPER_LAT));
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(String(HELPER_LNG));
    warnSpy.mockRestore();
  }, 20_000);

  it("stops tracking after cancellation/completion and does not replay a prior fix", async () => {
    const requester = sockets.find((client) => client.events.some((event) => event.payload?.user_id === users.requester));
    expect(requester).toBeDefined();
    const activeRequestIds = requestIds.slice(0, 2);
    await pool.query(
      "UPDATE help_requests SET status = 'cancelled' WHERE id = ANY($1::int[])",
      [[activeRequestIds[0]]],
    );
    await pool.query(
      "UPDATE help_requests SET status = 'completed' WHERE id = ANY($1::int[])",
      [[activeRequestIds[1]]],
    );

    const initialCount = requester!.events.filter((event) => event.type === "helper_location").length;
    const response = await withoutExternalFetch(() => request(app)
      .patch(`/api/users/${users.helper}/location`)
      .set("Authorization", `Bearer ${tokens.helper}`)
      .send({ lat: HELPER_LAT + 0.00001, lng: HELPER_LNG + 0.00001 }));
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(requester!.events.filter((event) => event.type === "helper_location")).toHaveLength(initialCount);

    requester!.socket.terminate();
    await waitUntil(() => requester!.socket.readyState === WebSocket.CLOSED);
    await wait(2100);
    const reconnected = await connect("requester");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(reconnected.events.some((event) => event.type === "helper_location")).toBe(false);
    expect(JSON.stringify(reconnected.events)).not.toContain(String(HELPER_LAT));
    expect(JSON.stringify(reconnected.events)).not.toContain(String(HELPER_LNG));
  }, 20_000);

  it("keeps online/offline presence ID-only and strips arrival GPS from request responses", async () => {
    const recipients = sockets.filter((client) => client.socket.readyState === WebSocket.OPEN);
    const response = await request(app)
      .get(`/api/requests/${requestIds[4]}`)
      .set("Authorization", `Bearer ${tokens.requester}`);
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty("arrival_lat");
    expect(response.body).not.toHaveProperty("arrival_lng");
    expect(JSON.stringify(response.body)).not.toContain(String(HELPER_LAT));
    expect(JSON.stringify(response.body)).not.toContain(String(HELPER_LNG));

    const [offline, online] = await withoutExternalFetch(async () => Promise.all([
      request(app)
        .patch(`/api/users/${users.helper}/helper-mode`)
        .set("Authorization", `Bearer ${tokens.helper}`)
        .send({ active: false }),
      request(app)
        .patch(`/api/users/${users.helper}/helper-mode`)
        .set("Authorization", `Bearer ${tokens.helper}`)
        .send({ active: true }),
    ]));
    expect(offline.status).toBe(200);
    expect(online.status).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const recipient of recipients) {
      for (const type of ["helper_offline", "helper_online"]) {
        const presenceEvents = recipient.events.filter((event) => event.type === type);
        for (const event of presenceEvents) {
          expect(event.payload).toEqual({ id: users.helper });
        }
        const serializedPresence = JSON.stringify(presenceEvents);
        expect(serializedPresence).not.toContain(String(HELPER_LAT));
        expect(serializedPresence).not.toContain(String(HELPER_LNG));
      }
    }
  }, 20_000);

  it("limits completion-linked gratitude to its requester and helper", async () => {
    const signedOutRead = await request(app).get("/api/gratitude");
    expect(signedOutRead.status).toBe(401);
    const signedOutWrite = await request(app)
      .post("/api/gratitude")
      .send({ request_id: requestIds[5], message: "Thank you so much." });
    expect(signedOutWrite.status).toBe(401);

    for (const key of ["unapproved", "suspended"]) {
      const read = await request(app)
        .get("/api/gratitude")
        .set("Authorization", `Bearer ${tokens[key]}`);
      expect([401, 403]).toContain(read.status);
      expect(JSON.stringify(read.body)).not.toContain("Synthetic private thanks");
      const write = await request(app)
        .post("/api/gratitude")
        .set("Authorization", `Bearer ${tokens[key]}`)
        .send({ request_id: requestIds[5], message: "Synthetic private thanks." });
      expect([401, 403]).toContain(write.status);
    }

    const notAHubFeed = await request(app)
      .get("/api/gratitude")
      .query({ hub_id: 1 })
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(notAHubFeed.status).toBe(400);

    const forgedAttribution = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.requester}`)
      .send({ request_id: requestIds[0], message: "Forged request." });
    expect(forgedAttribution.status).toBe(403);
    const forgedHelper = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.requester}`)
      .send({ request_id: requestIds[5], helper_id: users.unrelated, message: "Forged helper." });
    expect(forgedHelper.status).toBe(400);
    const incomplete = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.requester}`)
      .send({ request_id: requestIds[0], message: "Not completed yet." });
    expect(incomplete.status).toBe(409);

    const uniqueMessage = `Synthetic private thanks ${Date.now()}`;
    const created = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.requester}`)
      .send({ request_id: requestIds[5], message: uniqueMessage });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      request_id: requestIds[5],
      author_id: users.requester,
      helper_id: users.helper,
      message: uniqueMessage,
    });
    expect(created.body).not.toHaveProperty("likes");
    gratitudeIds.push(created.body.id as number);

    const senderRead = await request(app)
      .get("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.requester}`);
    expect(senderRead.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: created.body.id, message: uniqueMessage }),
    ]));
    const helperRead = await request(app)
      .get("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.helper}`);
    expect(helperRead.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: created.body.id, message: uniqueMessage }),
    ]));
    for (const key of ["unrelated", "admin"]) {
      const read = await request(app)
        .get("/api/gratitude")
        .set("Authorization", `Bearer ${tokens[key]}`);
      expect(read.status).toBe(200);
      expect(read.body.some((row: { id: number }) => row.id === created.body.id)).toBe(false);
      expect(JSON.stringify(read.body)).not.toContain(uniqueMessage);
    }

    const oldLike = await request(app).post(`/api/gratitude/${created.body.id}/like`);
    expect(oldLike.status).toBe(410);
    const oldPromotion = await request(app).post(`/api/gratitude/${created.body.id}/promote-to-story`);
    expect(oldPromotion.status).toBe(410);
    const oldModerationQueue = await request(app)
      .get("/api/admin/moderation-queue")
      .set("Authorization", `Bearer ${tokens.admin}`);
    expect(oldModerationQueue.status).toBe(404);
    const stored = await pool.query<{ likes: number; message: string }>(
      "SELECT likes, message FROM gratitude_posts WHERE id = $1",
      [created.body.id],
    );
    expect(stored.rows).toEqual([{ likes: 0, message: uniqueMessage }]);

    await wait(2100);
    const helperSocket = await connect("helper");
    await wait(2100);
    const unrelatedSocket = await connect("unrelated");
    await waitUntil(() => helperSocket.events.some((event) =>
      event.type === "new_gratitude" && event.payload?.id === created.body.id
    ));
    const helperDelivery = helperSocket.events.filter((event) =>
      event.type === "new_gratitude" && event.payload?.id === created.body.id
    );
    expect(helperDelivery).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ id: created.body.id, message: uniqueMessage }),
      }),
    ]);
    expect(JSON.stringify(unrelatedSocket.events)).not.toContain(uniqueMessage);
  }, 30_000);
});
