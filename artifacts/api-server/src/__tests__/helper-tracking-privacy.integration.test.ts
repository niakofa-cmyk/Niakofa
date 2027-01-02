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
import { exactLocationTargets, fuzzHelperCoords } from "../lib/helper-tracking";
import { fuzzRequestCoordinates } from "../lib/request-location";
import helpersRouter from "../routes/helpers";
import usersRouter from "../routes/users";
import requestsRouter from "../routes/requests";
import realtimeEventsRouter from "../routes/realtime-events";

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

function openSocket(
  url: string,
  userId?: number,
  token?: string,
  registration: "accepted" | "rejected" = "accepted",
  waitForPresence = true,
): Promise<SyntheticSocket> {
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
          : registration === "rejected"
            ? waitUntil(() => events.some((event) => event.type === "error"))
            : waitForPresence
              ? waitUntil(() => events.some((event) =>
                event.type === "presence_update" && event.payload?.user_id === userId
              ))
              : undefined)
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
  const chatMessageIds: number[] = [];
  const requestChatMarker = "Synthetic request-chat participant marker AUTHZ-REQUEST-CHAT-9126";
  const emergencyRequestIds: Record<string, number> = {};
  let emergencyRequestId: number;
  let mapHelperId: number;
  const sockets: SyntheticSocket[] = [];

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", usersRouter);
  app.use("/api", helpersRouter);
  app.use("/api", requestsRouter);
  app.use("/api", realtimeEventsRouter);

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

  async function connect(
    key: string,
    registration: "accepted" | "rejected" = "accepted",
    waitForPresence = true,
  ): Promise<SyntheticSocket> {
    const client = await openSocket(socketUrl, users[key], tokens[key], registration, waitForPresence);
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
    mapHelperId = await createUser("mapHelper", "approved", false, true);
    await pool.query(
      "UPDATE users SET lat = $2, lng = $3 WHERE id = $1",
      [mapHelperId, HELPER_LAT, HELPER_LNG],
    );
    await pool.query(
      `INSERT INTO user_settings(user_id, privacy_live_location, privacy_profile_visible)
       VALUES ($1, true, true)
       ON CONFLICT (user_id) DO UPDATE
         SET privacy_live_location = true, privacy_profile_visible = true`,
      [mapHelperId],
    );
    await pool.query("UPDATE users SET is_admin = true WHERE id = $1", [users.admin]);

    await createRequest(users.requester, "claimed");
    await createRequest(users.requester, "en_route");
    await createRequest(users.unapproved, "claimed");
    await createRequest(users.suspended, "arrived");
    await createRequest(users.requester, "cancelled");
    await createRequest(users.requester, "completed");
    const { rows: chatMessages } = await pool.query<{ id: number }>(
      `INSERT INTO chat_messages (request_id, sender_id, content)
       VALUES ($1, $2, $3) RETURNING id`,
      [requestIds[0], users.requester, requestChatMarker],
    );
    chatMessageIds.push(chatMessages[0].id);
    emergencyRequestId = await createEmergencyRequest(users.requester);
    emergencyRequestIds.claimed = await createEmergencyRequest(users.requester, "claimed", users.emergencyHelper);
    emergencyRequestIds.en_route = await createEmergencyRequest(users.requester, "en_route", users.emergencyHelper);
    emergencyRequestIds.arrived = await createEmergencyRequest(users.requester, "arrived", users.emergencyHelper);
    emergencyRequestIds.cancelled = await createEmergencyRequest(users.requester, "cancelled", users.emergencyHelper);
    emergencyRequestIds.completed = await createEmergencyRequest(users.requester, "completed", users.emergencyHelper);
    emergencyRequestIds.expired = await createEmergencyRequest(users.requester, "expired", users.emergencyHelper);
    emergencyRequestIds.unapproved_helper = await createEmergencyRequest(users.requester, "claimed", users.unapproved);
    emergencyRequestIds.suspended_helper = await createEmergencyRequest(users.requester, "claimed", users.suspended);
    emergencyRequestIds.unapproved_requester = await createEmergencyRequest(users.unapproved);
    emergencyRequestIds.suspended_requester = await createEmergencyRequest(users.suspended);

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
    if (requestIds.length && chatMessageIds.length) {
      await pool.query("DELETE FROM chat_messages WHERE id = ANY($1::int[])", [chatMessageIds]);
    }
    if (requestIds.length) {
      await pool.query(
        `DELETE FROM realtime_event_log
         WHERE payload->>'id' = ANY($1::text[])
            OR payload->>'request_id' = ANY($1::text[])
            OR audience_user_ids && $2::int[]`,
        [requestIds.map(String), Object.values(users)],
      );
    }
    if (requestIds.length) {
      await pool.query("DELETE FROM help_requests WHERE id = ANY($1::int[])", [requestIds]);
    }
    const userIds = Object.values(users);
    if (userIds.length) {
      await pool.query("DELETE FROM user_settings WHERE user_id = ANY($1::int[])", [userIds]);
    }
    if (userIds.length) {
      await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [userIds]);
    }
    await pool.end();
    jest.restoreAllMocks();
  }, 20_000);

  it("keeps emergency discovery, targeted sends, and replay approximate", async () => {
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    // Signed-out callers get nothing from the nearby feed (hardening
    // 2027-01-02): the discovery assertions below run as an approved member.
    const signedOutNearby = await request(app)
      .get("/api/requests/nearby")
      .query({ lat: EMERGENCY_REQUEST_LAT, lng: EMERGENCY_REQUEST_LNG, radius_miles: 1 });
    expect(signedOutNearby.status).toBe(401);
    expectNoSerializedExactLocation(signedOutNearby.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

    const publicNearby = await request(app)
      .get("/api/requests/nearby")
      .query({ lat: EMERGENCY_REQUEST_LAT, lng: EMERGENCY_REQUEST_LNG, radius_miles: 1 })
      .set("Authorization", `Bearer ${tokens.unrelated}`);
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
    const fuzzedCenterNearby = await request(app)
      .get("/api/requests/nearby")
      .query({
        lat: approximatePoint.lat,
        lng: approximatePoint.lng,
        radius_miles: 0.001,
      })
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(fuzzedCenterNearby.body.some((row: { id: number }) => row.id === emergencyRequestId)).toBe(true);

    const justOutsideFuzzedBoundary = await request(app)
      .get("/api/requests/nearby")
      .query({
        lat: approximatePoint.lat + 0.01 / 69,
        lng: approximatePoint.lng,
        radius_miles: 0.001,
      })
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(justOutsideFuzzedBoundary.body.some((row: { id: number }) => row.id === emergencyRequestId)).toBe(false);

    // Unapproved and suspended accounts are refused by the gate entirely.
    for (const token of [tokens.unapproved, tokens.suspended]) {
      const refused = await request(app)
        .get("/api/requests/nearby")
        .query({
          lat: approximatePoint.lat,
          lng: approximatePoint.lng,
          radius_miles: 0.001,
        })
        .set("Authorization", `Bearer ${token}`);
      expect(refused.status).toBe(403);
      expectNoSerializedExactLocation(
        refused.text,
        EMERGENCY_REQUEST_LAT,
        EMERGENCY_REQUEST_LNG,
      );
    }

    for (const token of [tokens.unrelated]) {
      const approximateForActor = await request(app)
        .get("/api/requests/nearby")
        .query({
          lat: approximatePoint.lat,
          lng: approximatePoint.lng,
          radius_miles: 0.001,
        })
        .set("Authorization", `Bearer ${token}`);
      const actorRequest = approximateForActor.body.find((row: { id: number }) => row.id === emergencyRequestId);
      expect(actorRequest).toMatchObject(approximatePoint);
      expectNoSerializedExactLocation(
        approximateForActor.text,
        EMERGENCY_REQUEST_LAT,
        EMERGENCY_REQUEST_LNG,
      );
    }

    const unapprovedList = await request(app)
      .get("/api/requests")
      .query({ status: "open" })
      .set("Authorization", `Bearer ${tokens.unapproved}`);
    expect(unapprovedList.status).toBe(200);
    const unapprovedEmergency = unapprovedList.body.find((row: { id: number }) => row.id === emergencyRequestId);
    expect(unapprovedEmergency).toBeUndefined();
    expectNoSerializedExactLocation(unapprovedList.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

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

    const unapprovedSocket = await connect("unapproved", "accepted", false);
    expect(unapprovedSocket.events.some((event) => event.type === "presence_update")).toBe(false);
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

    const unapprovedRequester = await request(app)
      .get(`/api/requests/${emergencyRequestIds.unapproved_requester}`)
      .set("Authorization", `Bearer ${tokens.unapproved}`);
    expect(unapprovedRequester.status).toBe(200);
    expectNoSerializedExactLocation(unapprovedRequester.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);
    const suspendedRequester = await request(app)
      .get(`/api/requests/${emergencyRequestIds.suspended_requester}`)
      .set("Authorization", `Bearer ${tokens.suspended}`);
    expect([200, 401, 403]).toContain(suspendedRequester.status);
    expectNoSerializedExactLocation(suspendedRequester.text, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG);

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

  it("keeps helper-map access gated and repeated nearby probes on the fuzzed point", async () => {
    const signedOut = await request(app)
      .get("/api/helpers/online")
      .query({ lat: HELPER_LAT, lng: HELPER_LNG, radius_miles: 1 });
    expect(signedOut.status).toBe(401);

    const unapproved = await request(app)
      .get("/api/helpers/online")
      .set("Authorization", `Bearer ${tokens.unapproved}`);
    expect(unapproved.status).toBe(403);
    const suspended = await request(app)
      .get("/api/helpers/online")
      .set("Authorization", `Bearer ${tokens.suspended}`);
    expect(suspended.status).toBe(403);

    const publicApproximation = await request(app)
      .get("/api/helpers/online")
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(publicApproximation.status).toBe(200);
    const mapHelper = publicApproximation.body.find((row: { id: number }) => row.id === mapHelperId);
    const approximatePoint = fuzzHelperCoords(HELPER_LAT, HELPER_LNG, mapHelperId);
    expect(mapHelper).toMatchObject(approximatePoint);
    expectNoSerializedExactLocation(publicApproximation.text, HELPER_LAT, HELPER_LNG);

    const probes = [
      { northMiles: 0, eastMiles: 0, radius: 0.001, expected: true },
      { northMiles: 0.04, eastMiles: 0, radius: 0.001, expected: true },
      { northMiles: -0.04, eastMiles: 0, radius: 0.001, expected: true },
      { northMiles: 0, eastMiles: 0.04, radius: 0.001, expected: true },
      { northMiles: 0, eastMiles: -0.04, radius: 0.001, expected: true },
      { northMiles: 0.06, eastMiles: 0, radius: 0.001, expected: false },
      { northMiles: -0.06, eastMiles: 0, radius: 0.001, expected: false },
      { northMiles: 0.14, eastMiles: 0, radius: 0.1, expected: true },
      { northMiles: 0.16, eastMiles: 0, radius: 0.1, expected: false },
    ];
    for (const probe of probes) {
      const queryPoint = {
        lat: approximatePoint.lat + probe.northMiles / 69,
        lng: approximatePoint.lng
          + probe.eastMiles / (69 * Math.cos(approximatePoint.lat * Math.PI / 180)),
      };
      const response = await request(app)
        .get("/api/helpers/online")
        .query({ ...queryPoint, radius_miles: probe.radius })
        .set("Authorization", `Bearer ${tokens.unrelated}`);
      expect(response.status).toBe(200);
      const included = response.body.some((row: { id: number }) => row.id === mapHelperId);
      expect(included).toBe(probe.expected);
      expectNoSerializedExactLocation(response.text, HELPER_LAT, HELPER_LNG);
    }
  });

  it("limits request-chat reads to its participants and admins", async () => {
    const requestId = requestIds[0];
    const signedOut = await request(app).get(`/api/requests/${requestId}/messages`);
    expect(signedOut.status).toBe(401);

    for (const key of ["requester", "helper", "admin"]) {
      const read = await request(app)
        .get(`/api/requests/${requestId}/messages`)
        .set("Authorization", `Bearer ${tokens[key]}`);
      expect(read.status).toBe(200);
      expect(read.text).toContain(requestChatMarker);
    }
    for (const key of ["unrelated", "unapproved", "suspended"]) {
      const read = await request(app)
        .get(`/api/requests/${requestId}/messages`)
        .set("Authorization", `Bearer ${tokens[key]}`);
      expect(read.status).toBe(403);
      expect(read.text).not.toContain(requestChatMarker);
    }
    const forgedRequest = await request(app)
      .get("/api/requests/2147483647/messages")
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(forgedRequest.status).toBe(404);
    expect(forgedRequest.text).not.toContain(requestChatMarker);
  }, 20_000);

  it("delivers exact fixes only to the approved requester of each active matched request", async () => {
    const requester = await connect("requester");
    await wait(2100);
    const unapproved = await connect("unapproved", "accepted", false);
    expect(unapproved.events.some((event) => event.type === "presence_update")).toBe(false);
    await wait(2100);
    const unrelated = await connect("unrelated");
    await wait(2100);
    const suspended = await connect("suspended", "rejected");
    expect(suspended.events.some((event) => event.type === "error")).toBe(true);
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

});
