import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import WebSocket from "ws";
import { pool } from "@workspace/db";
import { initWebSocketServer, stopHeartbeat } from "../lib/ws-hub";
import { parseAuth, signTokenById } from "../middlewares/auth";
import gratitudeRouter from "../routes/gratitude";

const integrationEnabled = process.env.GRATITUDE_PRIVACY_RUNTIME_TEST === "1";
const suite = integrationEnabled ? describe : describe.skip;

type CapturedEvent = { type?: string; payload?: Record<string, unknown> };
type SyntheticSocket = { socket: WebSocket; events: CapturedEvent[] };

function waitUntil(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - started >= timeoutMs) {
        return reject(new Error("Timed out waiting for synthetic gratitude WebSocket event"));
      }
      setTimeout(check, 10);
    };
    check();
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openSocket(
  url: string,
  userId?: number,
  token?: string,
  registration: "accepted" | "rejected" = "accepted",
): Promise<SyntheticSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const events: CapturedEvent[] = [];
    socket.on("message", (raw) => {
      try {
        events.push(JSON.parse(raw.toString()) as CapturedEvent);
      } catch {
        // Privacy assertions inspect only serialized application events.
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
            : waitUntil(() => events.some((event) =>
              event.type === "presence_update" && event.payload?.user_id === userId
            )))
        .then(() => resolve({ socket, events }))
        .catch(reject);
    });
  });
}

suite("synthetic private gratitude runtime privacy", () => {
  const app = express();
  const users: Record<string, number> = {};
  const tokens: Record<string, string> = {};
  const sockets: SyntheticSocket[] = [];
  let requestId: number | undefined;
  let unrelatedRequestId: number | undefined;
  let incompleteRequestId: number | undefined;
  let suspendedHelperRequestId: number | undefined;
  let server: Server | undefined;
  let websocketServer: ReturnType<typeof initWebSocketServer> | undefined;
  let socketUrl = "";

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", gratitudeRouter);

  async function createUser(key: string, state: {
    approvalStatus?: "approved" | "pending";
    suspended?: boolean;
    helper?: boolean;
    admin?: boolean;
  } = {}): Promise<number> {
    const email = `private-gratitude-${key}-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid`;
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users
         (name, email, approval_status, helper_status, helper_mode_active, is_helper,
          is_admin, is_suspended, deletion_status, is_disposable_test_account)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', true)
       RETURNING id`,
      [
        `Synthetic private gratitude ${key}`,
        email,
        state.approvalStatus ?? "approved",
        state.helper ? "approved" : "offline",
        state.helper ?? false,
        state.helper ?? false,
        state.admin ?? false,
        state.suspended ?? false,
      ],
    );
    const id = rows[0].id;
    users[key] = id;
    tokens[key] = signTokenById(id, 0);
    return id;
  }

  async function createRequest(ownerId: number, status: string, helperId: number | null): Promise<number> {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO help_requests
         (title, requester_id, helper_id, status, lat, lng)
       VALUES ('Synthetic private gratitude request', $1, $2, $3, 35.5, -96.5)
       RETURNING id`,
      [ownerId, helperId, status],
    );
    return rows[0].id;
  }

  async function connect(key: string, registration: "accepted" | "rejected" = "accepted"): Promise<SyntheticSocket> {
    const client = await openSocket(socketUrl, users[key], tokens[key], registration);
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
      throw new Error("Gratitude runtime test is restricted to local niakofa_dev on 127.0.0.1:55432.");
    }

    await createUser("sender");
    await createUser("recipient", { helper: true });
    await createUser("unrelated");
    await createUser("pending", { approvalStatus: "pending" });
    await createUser("suspended", { suspended: true });
    await createUser("suspendedHelper", { helper: true, suspended: true });
    await createUser("admin", { admin: true });
    requestId = await createRequest(users.sender, "completed", users.recipient);
    unrelatedRequestId = await createRequest(users.unrelated, "completed", users.recipient);
    incompleteRequestId = await createRequest(users.sender, "claimed", users.recipient);
    suspendedHelperRequestId = await createRequest(users.sender, "completed", users.suspendedHelper);

    const runningServer = createServer(app);
    server = runningServer;
    websocketServer = initWebSocketServer(runningServer);
    await new Promise<void>((resolve, reject) => {
      runningServer.once("error", reject);
      runningServer.listen(0, "127.0.0.1", resolve);
    });
    socketUrl = `ws://127.0.0.1:${(runningServer.address() as AddressInfo).port}/ws`;
  }, 30_000);

  afterAll(async () => {
    for (const client of sockets) client.socket.terminate();
    stopHeartbeat();
    const runningWebSocketServer = websocketServer;
    if (runningWebSocketServer) {
      await new Promise<void>((resolve) => runningWebSocketServer.close(() => resolve()));
    }
    const runningServer = server;
    if (runningServer?.listening) {
      await new Promise<void>((resolve) => runningServer.close(() => resolve()));
    }
    const userIds = Object.values(users);
    if (userIds.length) {
      await pool.query(
        "DELETE FROM realtime_event_log WHERE audience_user_ids && $1::int[]",
        [userIds],
      );
    }
    if (requestId !== undefined) {
      await pool.query("DELETE FROM gratitude_likes WHERE post_id IN (SELECT id FROM gratitude_posts WHERE request_id = $1)", [requestId]);
      await pool.query("DELETE FROM gratitude_posts WHERE request_id IN (SELECT id FROM help_requests WHERE requester_id = ANY($1::int[]))", [userIds]);
      await pool.query("DELETE FROM help_requests WHERE requester_id = ANY($1::int[])", [userIds]);
    }
    if (userIds.length) await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [userIds]);
    await pool.end();
  }, 30_000);

  it("keeps completed-request thank-yous private and participant-bound", async () => {
    if (requestId === undefined || unrelatedRequestId === undefined
      || incompleteRequestId === undefined || suspendedHelperRequestId === undefined) {
      throw new Error("Synthetic gratitude request fixtures were not initialized.");
    }
    const completedRequestId = requestId;
    const otherRequestId = unrelatedRequestId;
    const activeRequestId = incompleteRequestId;
    const suspendedHelperRequest = suspendedHelperRequestId;

    const signedOutRead = await request(app).get("/api/gratitude");
    expect(signedOutRead.status).toBe(401);
    const signedOutWrite = await request(app)
      .post("/api/gratitude")
      .send({ request_id: completedRequestId, message: "Synthetic private thanks." });
    expect(signedOutWrite.status).toBe(401);

    for (const key of ["pending", "suspended"]) {
      const read = await request(app)
        .get("/api/gratitude")
        .set("Authorization", `Bearer ${tokens[key]}`);
      expect([401, 403]).toContain(read.status);
      expect(JSON.stringify(read.body)).not.toContain("Synthetic private thanks");
      const write = await request(app)
        .post("/api/gratitude")
        .set("Authorization", `Bearer ${tokens[key]}`)
        .send({ request_id: completedRequestId, message: "Synthetic private thanks." });
      expect([401, 403]).toContain(write.status);
    }

    const hubFeed = await request(app)
      .get("/api/gratitude")
      .query({ hub_id: 1 })
      .set("Authorization", `Bearer ${tokens.unrelated}`);
    expect(hubFeed.status).toBe(400);

    const forgedRequest = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.sender}`)
      .send({ request_id: 2_147_483_647, message: "Forged request." });
    expect(forgedRequest.status).toBe(404);
    const forgedHelper = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.sender}`)
      .send({ request_id: completedRequestId, helper_id: users.unrelated, message: "Forged helper." });
    expect(forgedHelper.status).toBe(400);
    const unrelatedRequest = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.sender}`)
      .send({ request_id: otherRequestId, message: "Not the requester." });
    expect([403, 404]).toContain(unrelatedRequest.status);
    const incompleteRequest = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.sender}`)
      .send({ request_id: activeRequestId, message: "Not completed." });
    expect(incompleteRequest.status).toBe(409);

    const signedOutSocket = await openSocket(socketUrl);
    sockets.push(signedOutSocket);
    await wait(2100);
    const recipientSocket = await connect("recipient");
    await wait(2100);
    const unrelatedSocket = await connect("unrelated");
    await wait(2100);
    const suspendedHelperSocket = await connect("suspendedHelper", "rejected");

    const uniqueMessage = `Synthetic private thanks ${Date.now()}`;
    const created = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.sender}`)
      .send({ request_id: completedRequestId, message: uniqueMessage });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      request_id: completedRequestId,
      author_id: users.sender,
      helper_id: users.recipient,
      message: uniqueMessage,
    });
    expect(created.body).not.toHaveProperty("likes");

    for (const key of ["sender", "recipient"]) {
      const read = await request(app)
        .get("/api/gratitude")
        .set("Authorization", `Bearer ${tokens[key]}`);
      expect(read.status).toBe(200);
      expect(read.body).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: created.body.id, message: uniqueMessage }),
      ]));
    }
    for (const key of ["unrelated", "admin"]) {
      const read = await request(app)
        .get("/api/gratitude")
        .set("Authorization", `Bearer ${tokens[key]}`);
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.body)).not.toContain(uniqueMessage);
      expect(read.body.some((row: { id: number }) => row.id === created.body.id)).toBe(false);
    }

    await waitUntil(() => recipientSocket.events.some((event) =>
      event.type === "new_gratitude" && event.payload?.message === uniqueMessage
    ));
    const delivery = recipientSocket.events.filter((event) =>
      event.type === "new_gratitude" && event.payload?.message === uniqueMessage
    );
    expect(delivery).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ id: created.body.id, helper_id: users.recipient, message: uniqueMessage }),
      }),
    ]);
    for (const socket of [unrelatedSocket, signedOutSocket]) {
      expect(JSON.stringify(socket.events)).not.toContain(uniqueMessage);
      expect(socket.events.filter((event) => event.type === "new_gratitude")).toEqual([]);
      expect(socket.events.some((event) => event.payload?.request_id === completedRequestId)).toBe(false);
    }

    const suspendedRecipientMessage = `Synthetic suspended recipient thanks ${Date.now()}`;
    const suspendedRecipientWrite = await request(app)
      .post("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.sender}`)
      .send({ request_id: suspendedHelperRequest, message: suspendedRecipientMessage });
    expect(suspendedRecipientWrite.status).toBe(201);
    const suspendedRecipientRead = await request(app)
      .get("/api/gratitude")
      .set("Authorization", `Bearer ${tokens.suspendedHelper}`);
    expect(suspendedRecipientRead.status).toBe(403);
    expect(JSON.stringify(suspendedHelperSocket.events)).not.toContain(suspendedRecipientMessage);
    expect(suspendedHelperSocket.events.filter((event) => event.type === "new_gratitude")).toEqual([]);

    const persistedEvents = await pool.query<{ payload: unknown }>(
      "SELECT payload FROM realtime_event_log WHERE audience_user_ids && $1::int[]",
      [Object.values(users)],
    );
    expect(JSON.stringify(persistedEvents.rows)).not.toContain(uniqueMessage);
    expect(JSON.stringify(persistedEvents.rows)).not.toContain(suspendedRecipientMessage);

    expect((await request(app).post(`/api/gratitude/${created.body.id}/like`)).status).toBe(410);
    expect((await request(app).post(`/api/gratitude/${created.body.id}/promote-to-story`)).status).toBe(410);
    const stored = await pool.query<{ likes: number; message: string }>(
      "SELECT likes, message FROM gratitude_posts WHERE id = $1",
      [created.body.id],
    );
    expect(stored.rows).toEqual([{ likes: 0, message: uniqueMessage }]);
  }, 30_000);
});
