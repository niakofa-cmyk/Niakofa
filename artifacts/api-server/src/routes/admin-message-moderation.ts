import { Router } from "express";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  db,
  chatMessagesTable,
  diasporaHubMessagesTable,
  directMessagesTable,
  messageModerationReviewsTable,
  usersTable,
} from "@workspace/db";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { adminLimiter } from "../middlewares/rate-limit";
import { isMessageKind, type MessageKind } from "../lib/message-moderation";

const router = Router();

const TABLES = {
  direct: directMessagesTable,
  request: chatMessagesTable,
  hub: diasporaHubMessagesTable,
} as const;

// GET /admin/messages/flagged — held (undelivered) + pending (live-flagged)
// messages across direct, request chat, and hub messages, oldest first.
router.get("/admin/messages/flagged", requireAuth, requireAdmin(), adminLimiter, async (_req, res) => {
  const [direct, request, hub] = await Promise.all([
    db.select({
      id: directMessagesTable.id,
      sender_id: directMessagesTable.sender_id,
      sender_name: usersTable.name,
      body: directMessagesTable.body,
      moderation_status: directMessagesTable.moderation_status,
      moderation_reason: directMessagesTable.moderation_reason,
      created_at: directMessagesTable.created_at,
    }).from(directMessagesTable)
      .leftJoin(usersTable, eq(usersTable.id, directMessagesTable.sender_id))
      .where(inArray(directMessagesTable.moderation_status, ["pending", "held"]))
      .orderBy(asc(directMessagesTable.created_at)).limit(200),
    db.select({
      id: chatMessagesTable.id,
      sender_id: chatMessagesTable.sender_id,
      sender_name: usersTable.name,
      body: chatMessagesTable.content,
      moderation_status: chatMessagesTable.moderation_status,
      moderation_reason: chatMessagesTable.moderation_reason,
      created_at: chatMessagesTable.sent_at,
    }).from(chatMessagesTable)
      .leftJoin(usersTable, eq(usersTable.id, chatMessagesTable.sender_id))
      .where(inArray(chatMessagesTable.moderation_status, ["pending", "held"]))
      .orderBy(asc(chatMessagesTable.sent_at)).limit(200),
    db.select({
      id: diasporaHubMessagesTable.id,
      sender_id: diasporaHubMessagesTable.sender_user_id,
      sender_name: usersTable.name,
      body: diasporaHubMessagesTable.body,
      moderation_status: diasporaHubMessagesTable.moderation_status,
      moderation_reason: diasporaHubMessagesTable.moderation_reason,
      created_at: diasporaHubMessagesTable.created_at,
    }).from(diasporaHubMessagesTable)
      .leftJoin(usersTable, eq(usersTable.id, diasporaHubMessagesTable.sender_user_id))
      .where(inArray(diasporaHubMessagesTable.moderation_status, ["pending", "held"]))
      .orderBy(asc(diasporaHubMessagesTable.created_at)).limit(200),
  ]);

  const flagged = [
    ...direct.map((m) => ({ kind: "direct" as MessageKind, ...m })),
    ...request.map((m) => ({ kind: "request" as MessageKind, ...m })),
    ...hub.map((m) => ({ kind: "hub" as MessageKind, ...m })),
  ].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  return res.json({ flagged });
});

// POST /admin/messages/:kind/:id/moderate — approve (deliver/clear) or
// reject (stay undelivered, sender/admin visible only). Only pending/held
// rows; every decision writes a durable review record. Approving a held
// message makes it visible in history; it is not re-broadcast live.
router.post("/admin/messages/:kind/:id/moderate", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const adminId = req.authenticatedUserId!;
  const kind = req.params.kind;
  const messageId = Number(req.params.id);
  if (!isMessageKind(kind) || !Number.isSafeInteger(messageId) || messageId <= 0) {
    return res.status(400).json({ error: "Invalid message kind or id." });
  }
  const { action } = req.body as { action?: string };
  if (action !== "approve" && action !== "reject") {
    return res.status(400).json({ error: "action must be 'approve' or 'reject'." });
  }

  const table = TABLES[kind];
  const [updated] = await db.transaction(async (tx) => {
    const [row] = await tx.update(table)
      .set({
        moderation_status: action === "approve" ? "approved" : "rejected",
        moderation_reason: action === "approve" ? null : undefined,
        moderation_reviewed_by: adminId,
        moderation_reviewed_at: new Date(),
      })
      .where(and(
        eq(table.id, messageId),
        inArray(table.moderation_status, ["pending", "held"]),
      ))
      .returning({ id: table.id, moderation_status: table.moderation_status });
    if (!row) return [undefined];
    await tx.insert(messageModerationReviewsTable).values({
      message_kind: kind,
      message_id: messageId,
      action: action === "approve" ? "approved" : "rejected",
      reviewer_id: adminId,
    });
    return [row];
  });

  if (!updated) {
    const [check] = await db.select({ moderation_status: table.moderation_status })
      .from(table).where(eq(table.id, messageId)).limit(1);
    if (!check) return res.status(404).json({ error: "Message not found." });
    return res.status(409).json({
      error: "Message is not in pending moderation state.",
      moderation_status: check.moderation_status,
    });
  }

  return res.json({ ok: true, kind, id: updated.id, moderation_status: updated.moderation_status });
});

export default router;
