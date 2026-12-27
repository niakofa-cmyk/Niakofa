import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import express from "express";
import request from "supertest";
import { pool } from "@workspace/db";
import { parseAuth, signTokenById } from "../middlewares/auth";
import contentModerationRouter from "../routes/content-moderation";
import directMessagesRouter from "../routes/direct-messages";

const enabled = process.env.CONTENT_MODERATION_RUNTIME_TEST === "1";
const suite = enabled ? describe : describe.skip;

suite("held direct-message visibility and review on local PostgreSQL", () => {
  const app = express();
  const users: Record<string, number> = {};
  const tokens: Record<string, string> = {};
  let conversationId: number | undefined;
  let messageId: number | undefined;

  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", directMessagesRouter);
  app.use("/api", contentModerationRouter);

  const api = (key: string) => ({
    get: (path: string) => request(app).get(`/api${path}`).set("Authorization", `Bearer ${tokens[key]}`),
    post: (path: string, body?: unknown) => request(app).post(`/api${path}`)
      .set("Authorization", `Bearer ${tokens[key]}`)
      .send(body ?? {}),
  });

  async function createUser(key: string, state: { approval?: string; suspended?: boolean; admin?: boolean } = {}) {
    const email = `content-moderation-${key}-${Date.now()}-${Math.random().toString(16).slice(2)}@test.invalid`;
    const { rows } = await pool.query<{ id: number; token_version: number }>(`
      INSERT INTO users
        (name, email, approval_status, is_suspended, is_admin, trust_score,
         token_version, deletion_status, is_disposable_test_account)
      VALUES ($1, $2, $3, $4, $5, 1, 0, 'active', true)
      RETURNING id, token_version
    `, [
      `Synthetic moderation ${key}`,
      email,
      state.approval ?? "approved",
      state.suspended ?? false,
      state.admin ?? false,
    ]);
    users[key] = rows[0].id;
    tokens[key] = signTokenById(rows[0].id, rows[0].token_version);
  }

  beforeAll(async () => {
    const { rows } = await pool.query<{ database_name: string; address: string; port: number }>(
      "SELECT current_database() AS database_name, host(inet_server_addr()) AS address, inet_server_port() AS port",
    );
    if (rows[0]?.database_name !== "niakofa_dev" || rows[0]?.address !== "127.0.0.1" || rows[0]?.port !== 55432) {
      throw new Error("Content moderation runtime tests are restricted to local niakofa_dev on 127.0.0.1:55432.");
    }
    await createUser("author");
    await createUser("recipient");
    await createUser("unrelated");
    await createUser("pending", { approval: "pending" });
    await createUser("suspended", { suspended: true });
    await createUser("admin", { admin: true });
    await pool.query(
      "INSERT INTO user_settings(user_id, privacy_profile_visible) VALUES ($1, true)",
      [users.recipient],
    );
  }, 30_000);

  afterAll(async () => {
    if (messageId) {
      await pool.query("DELETE FROM message_notifications WHERE metadata->>'message_id' = $1", [String(messageId)]);
      await pool.query("DELETE FROM content_moderation_audit WHERE content_type = 'direct_message' AND content_id = $1", [messageId]);
      await pool.query("DELETE FROM direct_messages WHERE id = $1", [messageId]);
    }
    if (conversationId) await pool.query("DELETE FROM direct_conversations WHERE id = $1", [conversationId]);
    const userIds = Object.values(users);
    if (userIds.length) {
      await pool.query("DELETE FROM user_settings WHERE user_id = ANY($1::int[])", [userIds]);
      await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [userIds]);
    }
    await pool.end();
  }, 30_000);

  it("holds messages for the author, exposes them to admins, and releases only after approval", async () => {
    const created = await api("author").post("/messages/direct", {
      recipientId: users.recipient,
      body: "Synthetic review marker: I will hurt you tonight.",
    });
    expect(created.status).toBe(201);
    expect(created.body.message.moderation_status).toBe("held");
    conversationId = created.body.conversationId;
    messageId = created.body.message.id;

    const unsigned = await request(app).get(`/api/messages/direct/${conversationId}`);
    expect(unsigned.status).toBe(401);
    const authorRead = await api("author").get(`/messages/direct/${conversationId}`);
    expect(authorRead.status).toBe(200);
    expect(authorRead.text).toContain("Synthetic review marker");

    for (const key of ["recipient", "unrelated"]) {
      const read = await api(key).get(`/messages/direct/${conversationId}`);
      expect(read.status).toBe(key === "recipient" ? 200 : 404);
      expect(read.text).not.toContain("Synthetic review marker");
    }
    expect((await api("pending").get(`/messages/direct/${conversationId}`)).status).toBe(403);
    expect((await api("suspended").get(`/messages/direct/${conversationId}`)).status).toBe(403);

    const notificationBeforeApproval = await pool.query(
      "SELECT id FROM message_notifications WHERE metadata->>'message_id' = $1",
      [String(messageId)],
    );
    expect(notificationBeforeApproval.rows).toHaveLength(0);

    const adminQueue = await api("admin").get("/admin/content-moderation/queue");
    if (adminQueue.status !== 200) throw new Error(`Admin moderation queue returned ${adminQueue.status}: ${adminQueue.text}`);
    expect(adminQueue.status).toBe(200);
    expect(adminQueue.text).toContain("Synthetic review marker");
    expect(adminQueue.text).toContain(String(messageId));

    const resolved = await api("admin").post(`/admin/content-moderation/direct_message/${messageId}/resolve`, { decision: "approve" });
    expect(resolved.status).toBe(200);
    const recipientRead = await api("recipient").get(`/messages/direct/${conversationId}`);
    expect(recipientRead.status).toBe(200);
    expect(recipientRead.text).toContain("Synthetic review marker");

    const audit = await pool.query<{ decision: string }>(
      "SELECT decision FROM content_moderation_audit WHERE content_type = 'direct_message' AND content_id = $1 ORDER BY id",
      [messageId],
    );
    expect(audit.rows.map((row) => row.decision)).toEqual(["held", "approved"]);
    const notificationsAfterApproval = await pool.query(
      "SELECT id FROM message_notifications WHERE metadata->>'message_id' = $1",
      [String(messageId)],
    );
    expect(notificationsAfterApproval.rows).toHaveLength(1);
  });
});
