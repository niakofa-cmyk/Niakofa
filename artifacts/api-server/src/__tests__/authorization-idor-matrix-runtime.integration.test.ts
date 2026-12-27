import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import express from "express";
import request from "supertest";
import { pool } from "@workspace/db";
import { parseAuth, signTokenById } from "../middlewares/auth";
import directMessagesRouter from "../routes/direct-messages";
import messagesSocialRouter from "../routes/messages-social";
import realtimeEventsRouter from "../routes/realtime-events";
import usersRouter from "../routes/users";
import walletRouter from "../routes/wallet";

const integrationEnabled = process.env.AUTHZ_MATRIX_RUNTIME_TEST === "1";
const suite = integrationEnabled ? describe : describe.skip;

suite("synthetic user-scoped authorization and IDOR matrix", () => {
  const app = express();
  const users: Record<string, number> = {};
  const tokens: Record<string, string> = {};
  let conversationId: number | undefined;
  let ownerMessageId: number | undefined;
  let ownerNotificationId: number | undefined;
  let ownerCashoutId: number | undefined;
  let replayEventId: string | undefined;

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", directMessagesRouter);
  app.use("/api", messagesSocialRouter);
  app.use("/api", realtimeEventsRouter);
  app.use("/api", usersRouter);
  app.use("/api", walletRouter);

  async function createUser(key: string, state: {
    approvalStatus?: "approved" | "pending";
    suspended?: boolean;
    admin?: boolean;
  } = {}): Promise<number> {
    const email = `authz-matrix-${key}-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid`;
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users
         (name, email, approval_status, is_suspended, is_admin, trust_score,
          token_version, deletion_status, is_disposable_test_account)
       VALUES ($1, $2, $3, $4, $5, 0, 0, 'active', true)
       RETURNING id`,
      [
        `Synthetic authorization ${key}`,
        email,
        state.approvalStatus ?? "approved",
        state.suspended ?? false,
        state.admin ?? false,
      ],
    );
    const id = rows[0].id;
    users[key] = id;
    tokens[key] = signTokenById(id, 0);
    return id;
  }

  const api = (key: string) => ({
    get: (path: string) => request(app).get(`/api${path}`).set("Authorization", `Bearer ${tokens[key]}`),
    post: (path: string) => request(app).post(`/api${path}`).set("Authorization", `Bearer ${tokens[key]}`),
    put: (path: string) => request(app).put(`/api${path}`).set("Authorization", `Bearer ${tokens[key]}`),
  });

  beforeAll(async () => {
    const { rows } = await pool.query<{ database_name: string; address: string; port: number }>(
      "SELECT current_database() AS database_name, host(inet_server_addr()) AS address, inet_server_port() AS port",
    );
    if (rows[0]?.database_name !== "niakofa_dev"
      || rows[0]?.address !== "127.0.0.1"
      || rows[0]?.port !== 55432) {
      throw new Error("Authorization matrix runtime tests are restricted to local niakofa_dev on 127.0.0.1:55432.");
    }

    await createUser("owner");
    await createUser("counterparty");
    await createUser("unrelated");
    await createUser("pending", { approvalStatus: "pending" });
    await createUser("suspended", { suspended: true });
    await createUser("admin", { admin: true });

    const { rows: conversations } = await pool.query<{ id: number }>(
      "INSERT INTO direct_conversations(status) VALUES ('active') RETURNING id",
    );
    conversationId = conversations[0].id;
    await pool.query(
      `INSERT INTO direct_conversation_members(conversation_id, user_id)
       VALUES ($1, $2), ($1, $3)`,
      [conversationId, users.owner, users.counterparty],
    );
    const { rows: messages } = await pool.query<{ id: number }>(
      `INSERT INTO direct_messages(conversation_id, sender_id, body)
       VALUES ($1, $2, 'Synthetic private message marker AUTHZ-DM-9126')
       RETURNING id`,
      [conversationId, users.owner],
    );
    ownerMessageId = messages[0].id;

    const { rows: notifications } = await pool.query<{ id: number }>(
      `INSERT INTO message_notifications(user_id, actor_user_id, type, title, body, metadata)
       VALUES ($1, $2, 'chat', 'Synthetic private alert', 'AUTHZ-NOTIF-9126', '{"scope":"owner"}'::jsonb)
       RETURNING id`,
      [users.owner, users.counterparty],
    );
    ownerNotificationId = notifications[0].id;
    await pool.query(
      `INSERT INTO message_notifications(user_id, actor_user_id, type, title, body)
       VALUES ($1, $2, 'chat', 'Counterparty alert', 'Counterparty-only marker')`,
      [users.counterparty, users.owner],
    );

    await pool.query(
      `INSERT INTO user_settings(user_id, privacy_profile_visible, notif_wallet_updates)
       VALUES ($1, true, false), ($2, true, true)`,
      [users.owner, users.counterparty],
    );
    await pool.query(
      `INSERT INTO transactions(user_id, type, amount, description)
       VALUES ($1, 'credit', 12.34, 'Owner-only ledger marker'),
              ($2, 'credit', 56.78, 'Counterparty-only ledger marker')`,
      [users.owner, users.counterparty],
    );
    const { rows: cashouts } = await pool.query<{ id: number }>(
      `INSERT INTO wallet_cashouts(user_id, amount, state)
       VALUES ($1, 12.34, 'completed'), ($2, 56.78, 'completed')
       RETURNING id`,
      [users.owner, users.counterparty],
    );
    ownerCashoutId = cashouts[0].id;

    const { rows: events } = await pool.query<{ event_id: string }>(
      `INSERT INTO realtime_event_log
         (event_type, actor_id, conversation_kind, conversation_id, entity_id, audience_user_ids, payload)
       VALUES ('message.created', $1, 'direct', $2, $3, ARRAY[$1, $4]::integer[],
               '{"body":"AUTHZ-REPLAY-9126","private":true}'::jsonb)
       RETURNING event_id`,
      [users.owner, conversationId, String(ownerMessageId), users.counterparty],
    );
    replayEventId = events[0].event_id;
  }, 30_000);

  afterAll(async () => {
    const userIds = Object.values(users);
    if (userIds.length) {
      await pool.query(
        "DELETE FROM realtime_event_log WHERE audience_user_ids && $1::int[]",
        [userIds],
      );
      if (replayEventId) {
        await pool.query("DELETE FROM realtime_event_log WHERE event_id = $1::uuid", [replayEventId]);
      }
      await pool.query("DELETE FROM message_notifications WHERE user_id = ANY($1::int[])", [userIds]);
      if (ownerNotificationId) {
        await pool.query("DELETE FROM message_notifications WHERE id = $1", [ownerNotificationId]);
      }
      await pool.query("DELETE FROM transactions WHERE user_id = ANY($1::int[])", [userIds]);
      await pool.query("DELETE FROM wallet_cashouts WHERE user_id = ANY($1::int[])", [userIds]);
      await pool.query("DELETE FROM user_settings WHERE user_id = ANY($1::int[])", [userIds]);
    }
    if (conversationId) {
      await pool.query("DELETE FROM direct_conversations WHERE id = $1", [conversationId]);
    }
    if (userIds.length) await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [userIds]);
    await pool.end();
  }, 30_000);

  it("isolates direct messages, settings, wallet history, notifications, and replay", async () => {
    if (!conversationId || !ownerMessageId || !ownerNotificationId || !ownerCashoutId || !replayEventId) {
      throw new Error("Synthetic authorization fixtures were not initialized.");
    }

    for (const path of [
      `/messages/direct/${conversationId}`,
      "/messages/notifications",
      `/users/${users.owner}/settings`,
      `/users/${users.owner}/transactions`,
      "/wallet/cashout/history",
      "/realtime/events",
    ]) {
      expect((await request(app).get(`/api${path}`)).status).toBe(401);
    }

    const ownerConversation = await api("owner").get(`/messages/direct/${conversationId}`);
    expect(ownerConversation.status).toBe(200);
    expect(ownerConversation.text).toContain("AUTHZ-DM-9126");
    const counterpartyConversation = await api("counterparty").get(`/messages/direct/${conversationId}`);
    expect(counterpartyConversation.status).toBe(200);
    expect(counterpartyConversation.text).toContain("AUTHZ-DM-9126");

    for (const key of ["unrelated", "admin"]) {
      const read = await api(key).get(`/messages/direct/${conversationId}`);
      expect(read.status).toBe(404);
      expect(read.text).not.toContain("AUTHZ-DM-9126");
      expect((await api(key).get("/messages/direct/2147483647")).status).toBe(404);
      const readMarker = await api(key).post(`/messages/direct/conversations/${conversationId}/read`);
      expect(readMarker.status).toBe(404);
      const replay = await api(key).get("/realtime/events");
      expect(replay.status).toBe(200);
      expect(replay.text).not.toContain("AUTHZ-REPLAY-9126");
    }
    const memberReplay = await api("counterparty").get("/realtime/events");
    expect(memberReplay.status).toBe(200);
    expect(memberReplay.text).toContain("AUTHZ-REPLAY-9126");

    const newMessage = await api("owner")
      .post("/messages/direct")
      .send({ recipientId: users.counterparty, body: "Synthetic direct write marker AUTHZ-WRITE-9126" });
    expect(newMessage.status).toBe(201);
    expect(newMessage.text).not.toContain(tokens.owner);
    const outsiderConversationList = await api("unrelated").get("/messages/direct/conversations");
    expect(outsiderConversationList.status).toBe(200);
    expect(outsiderConversationList.text).not.toContain("AUTHZ-WRITE-9126");
    const recipientConversationList = await api("counterparty").get("/messages/direct/conversations");
    expect(recipientConversationList.status).toBe(200);
    expect(recipientConversationList.text).toContain("AUTHZ-WRITE-9126");

    const ownerNotifications = await api("owner").get("/messages/notifications");
    expect(ownerNotifications.status).toBe(200);
    expect(ownerNotifications.text).toContain("AUTHZ-NOTIF-9126");
    const unrelatedNotifications = await api("unrelated").get("/messages/notifications");
    expect(unrelatedNotifications.status).toBe(200);
    expect(unrelatedNotifications.text).not.toContain("AUTHZ-NOTIF-9126");
    const adminNotifications = await api("admin").get("/messages/notifications");
    expect(adminNotifications.status).toBe(200);
    expect(adminNotifications.text).not.toContain("AUTHZ-NOTIF-9126");

    const forgedNotificationRead = await api("unrelated")
      .post(`/messages/notifications/${ownerNotificationId}/read`);
    expect(forgedNotificationRead.status).toBe(200);
    expect((await api("unrelated").post("/messages/notifications/read-all")).status).toBe(200);
    const stillUnread = await pool.query<{ read_at: Date | null }>(
      "SELECT read_at FROM message_notifications WHERE id = $1",
      [ownerNotificationId],
    );
    expect(stillUnread.rows[0]?.read_at).toBeNull();
    expect((await api("owner").post(`/messages/notifications/${ownerNotificationId}/read`)).status).toBe(200);
    const ownerRead = await pool.query<{ read_at: Date | null }>(
      "SELECT read_at FROM message_notifications WHERE id = $1",
      [ownerNotificationId],
    );
    expect(ownerRead.rows[0]?.read_at).not.toBeNull();

    const ownerSettings = await api("owner").get(`/users/${users.owner}/settings`);
    expect(ownerSettings.status).toBe(200);
    expect(ownerSettings.body.notif_wallet_updates).toBe(false);
    const forgedSettingsRead = await api("unrelated").get(`/users/${users.owner}/settings`);
    expect(forgedSettingsRead.status).toBe(403);
    const forgedSettingsWrite = await api("unrelated")
      .put(`/users/${users.owner}/settings`)
      .send({ notif_wallet_updates: true });
    expect(forgedSettingsWrite.status).toBe(403);
    expect((await api("owner").put(`/users/${users.owner}/settings`).send({ notif_wallet_updates: true })).status).toBe(200);
    const savedSettings = await pool.query<{ notif_wallet_updates: boolean }>(
      "SELECT notif_wallet_updates FROM user_settings WHERE user_id = $1",
      [users.owner],
    );
    expect(savedSettings.rows).toEqual([{ notif_wallet_updates: true }]);
    for (const key of ["pending", "suspended", "admin"]) {
      expect((await api(key).get(`/users/${users.owner}/settings`)).status).toBe(403);
      expect((await api(key).put(`/users/${users.owner}/settings`).send({ notif_wallet_updates: false })).status).toBe(403);
    }

    const ownerTransactions = await api("owner").get(`/users/${users.owner}/transactions`);
    expect(ownerTransactions.status).toBe(200);
    expect(ownerTransactions.text).toContain("Owner-only ledger marker");
    const forgedTransactions = await api("unrelated").get(`/users/${users.owner}/transactions`);
    expect(forgedTransactions.status).toBe(403);
    expect(forgedTransactions.text).not.toContain("Owner-only ledger marker");
    for (const key of ["pending", "suspended", "admin"]) {
      expect((await api(key).get(`/users/${users.owner}/transactions`)).status).toBe(403);
    }
    const ownerCashoutHistory = await api("owner").get("/wallet/cashout/history");
    expect(ownerCashoutHistory.status).toBe(200);
    expect(ownerCashoutHistory.body.some((row: { id: number }) => row.id === ownerCashoutId)).toBe(true);
    const counterpartyCashoutHistory = await api("counterparty").get("/wallet/cashout/history");
    expect(counterpartyCashoutHistory.status).toBe(200);
    expect(counterpartyCashoutHistory.body.some((row: { id: number }) => row.id === ownerCashoutId)).toBe(false);
    expect((await api("admin").get("/admin/cashouts")).status).toBe(200);
    expect((await api("unrelated").get("/admin/cashouts")).status).toBe(403);

    for (const key of ["pending", "suspended"]) {
      expect((await api(key).get(`/messages/direct/${conversationId}`)).status).toBe(403);
      expect((await api(key).get("/messages/notifications")).status).toBe(403);
      expect((await api(key).get("/wallet/cashout/history")).status).toBe(403);
      expect((await api(key).get("/realtime/events")).status).toBe(403);
    }

    const publicOwnerProfile = await api("unrelated").get(`/users/${users.owner}/public`);
    expect(publicOwnerProfile.status).toBe(200);
    expect(publicOwnerProfile.text).not.toContain("Owner-only ledger marker");
    expect(publicOwnerProfile.body).not.toHaveProperty("benevolence_wallet");
    expect(publicOwnerProfile.body).not.toHaveProperty("goodwill_score");
    expect((await api("unrelated").get(`/users/${users.owner}`)).status).toBe(403);
    await pool.query(
      "UPDATE user_settings SET privacy_profile_visible = false WHERE user_id = $1",
      [users.owner],
    );
    expect((await api("unrelated").get(`/users/${users.owner}/public`)).status).toBe(404);
    expect((await api("admin").get(`/users/${users.owner}/public`)).status).toBe(200);
  }, 30_000);
});
