import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import WebSocket from "ws";
import { pool } from "@workspace/db";
import { broadcast, initWebSocketServer, stopHeartbeat } from "../lib/ws-hub";
import { logger } from "../lib/logger";
import { parseAuth, signTokenById } from "../middlewares/auth";
import { exactLocationTargets } from "../lib/helper-tracking";
import usersRouter from "../routes/users";
import requestsRouter from "../routes/requests";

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
  let emergencyRequestId: number;
  const sockets: SyntheticSocket[] = [];

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", usersRouter);
  app.use("/api", requestsRouter);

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

  async function createEmergencyRequest(requesterId: number): Promise<number> {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO help_requests (title, requester_id, status, urgency, lat, lng)
       VALUES ('Synthetic emergency privacy reproduction', $1, 'open', 'emergency', $2, $3)
       RETURNING id`,
      [requesterId, EMERGENCY_REQUEST_LAT, EMERGENCY_REQUEST_LNG],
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

    await createRequest(users.requester, "claimed");
    await createRequest(users.requester, "en_route");
    await createRequest(users.unapproved, "claimed");
    await createRequest(users.suspended, "arrived");
    await createRequest(users.requester, "cancelled");
    await createRequest(users.requester, "completed");
    emergencyRequestId = await createEmergencyRequest(users.requester);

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
        "DELETE FROM realtime_event_log WHERE payload->>'id' = ANY($1::text[])",
        [requestIds.map(String)],
      );
      await pool.query("DELETE FROM help_requests WHERE id = ANY($1::int[])", [requestIds]);
    }
    const userIds = Object.values(users);
    if (userIds.length) {
      await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [userIds]);
    }
    await pool.end();
  }, 20_000);

  it("reproduces exact emergency coordinates in public and unapproved discovery before the fix", async () => {
    const publicNearby = await request(app)
      .get("/api/requests/nearby")
      .query({ lat: EMERGENCY_REQUEST_LAT, lng: EMERGENCY_REQUEST_LNG, radius_miles: 1 });
    expect(publicNearby.status).toBe(200);
    const publicEmergency = publicNearby.body.find((row: { id: number }) => row.id === emergencyRequestId);
    expect(publicEmergency).toMatchObject({
      urgency: "emergency",
      lat: EMERGENCY_REQUEST_LAT,
      lng: EMERGENCY_REQUEST_LNG,
    });

    const unapprovedList = await request(app)
      .get("/api/requests")
      .query({ status: "open" })
      .set("Authorization", `Bearer ${tokens.unapproved}`);
    expect(unapprovedList.status).toBe(200);
    const unapprovedEmergency = unapprovedList.body.find((row: { id: number }) => row.id === emergencyRequestId);
    expect(unapprovedEmergency).toMatchObject({
      urgency: "emergency",
      lat: EMERGENCY_REQUEST_LAT,
      lng: EMERGENCY_REQUEST_LNG,
    });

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
    expect(serializedBroadcast).toContain(String(EMERGENCY_REQUEST_LAT));
    expect(serializedBroadcast).toContain(String(EMERGENCY_REQUEST_LNG));
    unapprovedSocket.socket.terminate();
    await wait(2100);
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
    expect(exactFrames.map((event) => event.payload?.request_id)).toEqual(requestIds.slice(0, 2));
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
