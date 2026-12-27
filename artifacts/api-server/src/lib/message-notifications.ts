import { db, messageNotificationsTable } from "@workspace/db";
import { logger } from "./logger";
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
