import { eq } from "drizzle-orm";
import { db, messageNotificationsTable, usersTable } from "@workspace/db";
import { logger } from "./logger";
import { isBlockedBetween } from "./user-blocks";
import { isApprovedWsActor } from "./ws-actor-standing";
import { sendToUser } from "./ws-hub";

export type MessageNotificationType =
  | "chat"
  | "call"
  | "hub_message"
  | "story"
  | "story_reaction"
  | "story_share"
  | "story_mention"
  | "community"
  | "exchange"
  | "system";

/**
 * Direct/hub messages and incoming calls must also go out as web push:
 * the in-app row + WebSocket only reach a member who already has the app
 * open, so a closed app meant no alert at all (an incoming call was
 * simply missed). Other types keep their existing channels — Exchange
 * coordination already pushes separately, story/community activity is
 * opt-in discovery — so they must not double-push from here.
 */
export function messageNotificationPush(input: {
  type: MessageNotificationType;
  title: string;
  body: string;
  actionUrl?: string | null;
}): { title: string; body: string; url?: string; urgency: string; notifType: "messages" } | null {
  if (input.type !== "chat" && input.type !== "hub_message" && input.type !== "call") return null;
  return {
    title: input.title.slice(0, 160),
    body: input.body.slice(0, 160),
    // Service worker only accepts root-relative paths.
    url: input.actionUrl?.startsWith("/") && !input.actionUrl.startsWith("//")
      ? input.actionUrl
      : undefined,
    urgency: input.type === "call" ? "high" : "normal",
    notifType: "messages",
  };
}

/**
 * Chat/hub/call notification bodies are participant-content previews
 * (the DM or Hub message text itself, or an incoming-call alert). The
 * notification center HTTP routes mount requireApproved, and the
 * realtime direct_message/hub/call channels are approved-only, so a
 * pending, denied, or suspended recipient must not receive the preview
 * through the side doors this module owns: the stored row (readable
 * later if standing changes), the live message_notification socket
 * frame (+ replayable unified event), or web push. Other types are
 * notices about the recipient's own listings/activity (Exchange
 * hold/expiry/safety, story activity, system) and keep their existing
 * audience.
 */
export function messageNotificationRequiresApprovedRecipient(
  type: MessageNotificationType,
): boolean {
  return type === "chat" || type === "hub_message" || type === "call";
}

async function recipientMayReceivePreview(userId: number): Promise<boolean> {
  try {
    const [recipient] = await db
      .select({
        approval_status: usersTable.approval_status,
        is_suspended: usersTable.is_suspended,
        trust_score: usersTable.trust_score,
        deletion_status: usersTable.deletion_status,
      })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    return isApprovedWsActor(recipient);
  } catch (err) {
    // Fail closed: a preview must not leak because the standing
    // lookup failed. The message itself is already stored for the
    // recipient's inbox; only this notification is skipped.
    logger.warn({ err, user_id: userId }, "message notification recipient standing lookup failed — preview notification skipped");
    return false;
  }
}

/**
 * The notification list already hides rows from a blocked-pair actor,
 * but creation had no block check: the stored row, the live
 * message_notification socket frame, and (for chat/hub/call) web push
 * still delivered the actor's title/body/action link — e.g. a Hub
 * message preview pushed to a member in a blocked pair with the
 * sender. Guard centrally so every creation path is covered, not
 * just callers that pre-filter. System notifications (null actor)
 * are exempt. Fail closed on lookup error, like the preview gate:
 * only this notification is skipped, never the underlying action.
 */
async function actorBlockedWithRecipient(
  userId: number,
  actorUserId: number | null | undefined,
): Promise<boolean> {
  if (actorUserId == null) return false;
  try {
    return await isBlockedBetween(userId, actorUserId);
  } catch (err) {
    logger.warn({ err, user_id: userId, actor_user_id: actorUserId }, "message notification block lookup failed — notification skipped");
    return true;
  }
}

export async function createMessageNotification(input: {
  userId: number;
  actorUserId?: number | null;
  type: MessageNotificationType;
  title: string;
  body: string;
  actionUrl?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  if (input.userId === input.actorUserId) return;
  if (await actorBlockedWithRecipient(input.userId, input.actorUserId)) return;
  if (
    messageNotificationRequiresApprovedRecipient(input.type) &&
    !(await recipientMayReceivePreview(input.userId))
  ) {
    return;
  }
  const [row] = await db.insert(messageNotificationsTable).values({
    user_id: input.userId,
    actor_user_id: input.actorUserId ?? null,
    type: input.type,
    title: input.title.slice(0, 160),
    body: input.body.slice(0, 500),
    action_url: input.actionUrl ?? null,
    metadata: input.metadata ?? {},
  }).onConflictDoNothing().returning({
    id: messageNotificationsTable.id,
    type: messageNotificationsTable.type,
    title: messageNotificationsTable.title,
    body: messageNotificationsTable.body,
    action_url: messageNotificationsTable.action_url,
    actor_user_id: messageNotificationsTable.actor_user_id,
    metadata: messageNotificationsTable.metadata,
    created_at: messageNotificationsTable.created_at,
  });

  if (!row) return;
  sendToUser(input.userId, {
    type: "message_notification",
    payload: {
      id: String(row.id),
      type: row.type,
      title: row.title,
      body: row.body,
      actionUrl: row.action_url,
      actor_user_id: row.actor_user_id,
      metadata: row.metadata,
      time: row.created_at.toISOString(),
      read_at: null,
    },
  });

  const push = messageNotificationPush(input);
  if (push) {
    // Lazy import avoids a circular dependency (routes/push imports lib
    // modules), same as community-pool. Fire-and-forget: a push failure
    // must never fail the message/call that created the notification.
    void import("../routes/push")
      .then(({ sendPushToUser }) => sendPushToUser(input.userId, push))
      .catch((err) => {
        logger.warn({ err, user_id: input.userId, type: input.type }, "message notification push failed — in-app notification still delivered");
      });
  }
}
