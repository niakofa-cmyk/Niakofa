import { Router } from "express";
import { and, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  directConversationMembersTable,
  directConversationsTable,
  directMessagesTable,
  diasporaHubMessagesTable,
  audioCircleMessagesTable,
  audioCircleParticipantsTable,
  chatMessagesTable,
  gratitudePostsTable,
  requestsTable,
  usersTable,
} from "@workspace/db";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { adminLimiter } from "../middlewares/rate-limit";
import { recordContentModerationEvent, type ModeratedContentType } from "../lib/content-moderation-audit";
import { sendToCircleParticipants, sendToUsers, sendToUser } from "../lib/ws-hub";
import { createMessageNotification } from "../lib/message-notifications";
import { logger } from "../lib/logger";
import { blockedUserIdsAgainst } from "../lib/user-blocks";

const router = Router();
const reviewableContentTypes = new Set<ModeratedContentType>([
  "recurring_request",
  "community_post",
  "community_comment",
  "community_story",
  "community_story_comment",
  "exchange_listing",
  "gratitude",
  "griot_story",
  "direct_message",
  "hub_message",
  "request_message",
  "circle_message",
]);

function positiveId(value: unknown): number | null {
  const id = Number.parseInt(String(value ?? ""), 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

router.get("/admin/content-moderation/queue", requireAuth, requireAdmin(), adminLimiter, async (_req, res) => {
  const result = await db.execute<{
    content_type: ModeratedContentType;
    content_id: number;
    author_user_id: number | null;
    content_preview: string;
    moderation_status: string;
    moderation_reason: string | null;
    created_at: Date;
  }>(sql`
    SELECT *
    FROM (
      SELECT 'recurring_request'::text AS content_type, id AS content_id, user_id AS author_user_id,
        LEFT(CONCAT_WS(E'\\n', title, description), 1200) AS content_preview,
        moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM recurring_requests
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'community_post', id, author_id,
        LEFT(body, 1200), moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM hub_community_posts
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'community_comment', id, author_id,
        LEFT(body, 1200), moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM hub_community_post_comments
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'community_story', id, author_user_id,
        LEFT(CONCAT_WS(E'\\n', caption, array_to_string(tags, ' ')), 1200),
        moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM community_stories
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'community_story_comment', id, author_user_id,
        LEFT(body, 1200), moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM community_story_comments
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'exchange_listing', id, seller_id,
        LEFT(CONCAT_WS(E'\\n', title, description, pickup_notes), 1200),
        moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM exchange_listings
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'gratitude', id, author_id,
        LEFT(message, 1200), moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM gratitude_posts
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'griot_story', id, author_id,
        LEFT(CONCAT_WS(E'\\n', title, prompt, text_content), 1200),
        moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM griot_stories
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'direct_message', id, sender_id,
        LEFT(body, 1200), moderation_status::text AS moderation_status, moderation_reason, created_at::timestamptz AS created_at
      FROM direct_messages
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'hub_message', id, sender_user_id,
        LEFT(body, 1200), moderation_status, moderation_reason, created_at
      FROM diaspora_hub_messages
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'request_message', id, sender_id,
        LEFT(content, 1200), moderation_status::text AS moderation_status, moderation_reason, sent_at::timestamptz AS created_at
      FROM chat_messages
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
      UNION ALL
      SELECT 'circle_message', id, sender_id,
        LEFT(body, 1200), moderation_status::text AS moderation_status, moderation_reason, sent_at::timestamptz AS created_at
      FROM audio_circle_messages
      WHERE moderation_status IN ('held', 'pending')
         OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL)
    ) AS queue
    ORDER BY created_at DESC, content_type, content_id DESC
    LIMIT 250
  `).catch((error: unknown) => {
    logger.error({
      errorName: error instanceof Error ? error.name : typeof error,
    }, "content moderation queue read failed");
    return null;
  });
  if (!result) return res.status(503).json({ error: "Content moderation queue is temporarily unavailable." });
  return res.json({
    items: result.rows.map((row) => ({
      ...row,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    })),
  });
});

/**
 * Realtime/notification recipients for a moderation-approved message,
 * minus anyone in a blocked pair with the sender. Approval releases held
 * content, but it must not defeat the block the live send paths enforce
 * (DM, request chat, circle chat): a pair that blocked each other while
 * the message sat in review never receives its body or a notification.
 * The sender keeps their own frame. Lookup failure throws, failing
 * closed with no delivery.
 */
async function recipientsNotBlockedWithSender(
  userIds: number[],
  senderId: number | null,
): Promise<number[]> {
  // A null sender (legacy/system row) has no account to be in a blocked
  // pair with, so there is no recipient to filter.
  if (senderId === null) return userIds;
  const blockedIds = await blockedUserIdsAgainst(userIds, [senderId]);
  return userIds.filter((id) => !blockedIds.has(id));
}

async function deliverApprovedMessage(contentType: ModeratedContentType, contentId: number) {
  if (contentType === "direct_message") {
    const [message] = await db.select().from(directMessagesTable).where(sql`${directMessagesTable.id} = ${contentId}`).limit(1);
    if (!message) return;
    const members = await db.select({ user_id: directConversationMembersTable.user_id })
      .from(directConversationMembersTable)
      .innerJoin(usersTable, sql`${usersTable.id} = ${directConversationMembersTable.user_id}`)
      .innerJoin(directConversationsTable, sql`${directConversationsTable.id} = ${directConversationMembersTable.conversation_id}`)
      .where(and(
        sql`${directConversationMembersTable.conversation_id} = ${message.conversation_id}`,
        sql`${directConversationsTable.status} = 'active'`,
        sql`${usersTable.approval_status} = 'approved'`,
        sql`${usersTable.is_suspended} = false`,
        sql`${usersTable.deletion_status} = 'active'`,
      ));
    const recipients = await recipientsNotBlockedWithSender(
      members.map((member) => member.user_id),
      message.sender_id,
    );
    sendToUsers(recipients, {
      type: "direct_message",
      payload: { conversation_id: message.conversation_id, message: { ...message, moderation_reason: null } },
    });
    const [sender] = await db.select({ name: usersTable.name }).from(usersTable).where(sql`${usersTable.id} = ${message.sender_id}`).limit(1);
    await Promise.all(recipients.filter((id) => id !== message.sender_id).map((userId) =>
      createMessageNotification({
        userId,
        actorUserId: message.sender_id,
        type: "chat",
        title: sender?.name ? `New message from ${sender.name}` : "New message",
        body: "A message is ready after safety review.",
        actionUrl: `/messages?mode=direct&conversation=${message.conversation_id}`,
        metadata: { conversation_id: message.conversation_id, message_id: message.id },
      })
    ));
  } else if (contentType === "request_message") {
    const [message] = await db.select().from(chatMessagesTable).where(sql`${chatMessagesTable.id} = ${contentId}`).limit(1);
    if (!message) return;
    const [request] = await db.select({
      requester_id: requestsTable.requester_id,
      helper_id: requestsTable.helper_id,
    }).from(requestsTable).where(sql`${requestsTable.id} = ${message.request_id}`).limit(1);
    if (!request) return;
    const [sender] = await db.select({ name: usersTable.name, avatar_url: usersTable.avatar_url })
      .from(usersTable).where(sql`${usersTable.id} = ${message.sender_id}`).limit(1);
    const participantIds = [request.requester_id, request.helper_id].filter((value): value is number => value !== null);
    const eligibleRows = participantIds.length ? await db.select({ id: usersTable.id })
      .from(usersTable)
      .where(and(
        inArray(usersTable.id, participantIds),
        sql`${usersTable.approval_status} = 'approved'`,
        sql`${usersTable.is_suspended} = false`,
        sql`${usersTable.deletion_status} = 'active'`,
      )) : [];
    const eligibleIds = await recipientsNotBlockedWithSender(
      eligibleRows.map((row) => row.id),
      message.sender_id,
    );
    sendToUsers(eligibleIds, {
      type: "chat_message",
      payload: {
        request_id: message.request_id,
        message: {
          id: String(message.id),
          request_id: message.request_id,
          sender_id: message.sender_id,
          sender_name: sender?.name ?? "Unknown",
          sender_avatar: sender?.avatar_url ?? null,
          body: message.content,
          moderation_status: "approved",
          created_at: message.sent_at.toISOString(),
        },
      },
    });
  } else if (contentType === "hub_message") {
    const [message] = await db.select().from(diasporaHubMessagesTable)
      .where(sql`${diasporaHubMessagesTable.id} = ${contentId}`).limit(1);
    if (!message) return;
    const recipientRows = await db.execute<{ user_id: number }>(sql`
      SELECT DISTINCT hm.user_id
      FROM diaspora_hub_conversations c
      JOIN hub_memberships hm ON hm.hub_id IN (c.hub_a_id, c.hub_b_id)
      JOIN users u ON u.id = hm.user_id
      WHERE c.id = ${message.conversation_id}
        AND hm.status = 'approved'
        AND u.approval_status = 'approved'
        AND u.is_suspended = false
        AND u.deletion_status = 'active'
    `);
    const recipients = await recipientsNotBlockedWithSender(
      recipientRows.rows.map((row) => Number(row.user_id)).filter((id) => id > 0),
      message.sender_user_id,
    );
    const [sender] = await db.select({
      name: usersTable.name,
    }).from(usersTable).where(sql`${usersTable.id} = ${message.sender_user_id}`).limit(1);
    sendToUsers(recipients, {
      type: "hub_message",
      payload: {
        conversation_id: message.conversation_id,
        message: { ...message, sender_name: sender?.name ?? "Hub member", moderation_reason: null },
      },
    });
    await Promise.all(recipients.filter((id) => id !== message.sender_user_id).map((userId) =>
      createMessageNotification({
        userId,
        actorUserId: message.sender_user_id,
        type: "hub_message",
        title: "A Hub message is ready after safety review",
        body: "Open your Hub conversation to read it.",
        actionUrl: `/messages?mode=hub&conversation=${message.conversation_id}`,
        metadata: { conversation_id: message.conversation_id, message_id: message.id },
      })
    ));
  } else if (contentType === "circle_message") {
    const [message] = await db.select().from(audioCircleMessagesTable)
      .where(sql`${audioCircleMessagesTable.id} = ${contentId}`).limit(1);
    if (!message) return;
    const activeRows = await db.select({ user_id: audioCircleParticipantsTable.user_id })
      .from(audioCircleParticipantsTable)
      .innerJoin(usersTable, sql`${usersTable.id} = ${audioCircleParticipantsTable.user_id}`)
      .where(and(
        sql`${audioCircleParticipantsTable.session_id} = ${message.session_id}`,
        sql`${audioCircleParticipantsTable.left_at} IS NULL`,
        sql`${usersTable.approval_status} = 'approved'`,
        sql`${usersTable.is_suspended} = false`,
        sql`${usersTable.deletion_status} = 'active'`,
      ));
    sendToCircleParticipants(
      await recipientsNotBlockedWithSender(
        activeRows.map((row) => row.user_id),
        message.sender_id,
      ),
      {
      type: "circle_chat_message",
      payload: {
        session_id: message.session_id,
        id: `db-${message.id}`,
        user_id: message.sender_id,
        body: message.body,
        moderation_status: "approved",
        created_at: message.sent_at.toISOString(),
      },
      },
    );
  } else if (contentType === "gratitude") {
    const [post] = await db.select().from(gratitudePostsTable)
      .where(sql`${gratitudePostsTable.id} = ${contentId}`).limit(1);
    if (!post || post.helper_id === null) return;
    const [helper] = await db.select({ id: usersTable.id }).from(usersTable).where(and(
      sql`${usersTable.id} = ${post.helper_id}`,
      sql`${usersTable.approval_status} = 'approved'`,
      sql`${usersTable.is_suspended} = false`,
      sql`${usersTable.deletion_status} = 'active'`,
    )).limit(1);
    if (!helper) return;
    const [helperRecipient] = await recipientsNotBlockedWithSender(
      [post.helper_id],
      post.author_id,
    );
    if (helperRecipient === undefined) return;
    sendToUser(post.helper_id, {
      type: "new_gratitude",
      payload: {
        id: post.id,
        request_id: post.request_id,
        author_id: post.author_id,
        helper_id: post.helper_id,
        message: post.message,
        request_title: post.request_title,
        created_at: post.created_at,
      },
    });
  }
}

router.post("/admin/content-moderation/:contentType/:id/resolve", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const contentType = String(req.params.contentType) as ModeratedContentType;
  const id = positiveId(req.params.id);
  const decision = req.body?.decision;
  if (!id || !reviewableContentTypes.has(contentType) || !["approve", "reject"].includes(decision)) {
    return res.status(400).json({ error: "Invalid moderation decision." });
  }
  const moderatorId = req.authenticatedUserId!;
  const approved = decision === "approve";
  let updated = false;

  switch (contentType) {
    case "recurring_request":
      updated = (await db.execute(sql`
        UPDATE recurring_requests
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL,
            active = CASE WHEN ${approved} THEN active ELSE false END
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "community_post":
      updated = (await db.execute(sql`
        UPDATE hub_community_posts
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "community_comment":
      updated = (await db.execute(sql`
        UPDATE hub_community_post_comments
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "community_story":
      updated = (await db.execute(sql`
        UPDATE community_stories
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL,
            status = CASE WHEN ${approved} AND status = 'pending' AND expires_at > now()
              THEN 'published' ELSE status END
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "community_story_comment":
      updated = (await db.execute(sql`
        UPDATE community_story_comments
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "exchange_listing":
      updated = (await db.execute(sql`
        UPDATE exchange_listings
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL,
            updated_at = now()
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "gratitude":
      updated = (await db.execute(sql`
        UPDATE gratitude_posts
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "griot_story":
      updated = (await db.execute(sql`
        UPDATE griot_stories
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL,
            status = CASE WHEN ${approved} AND status = 'pending_review' THEN 'published' ELSE status END,
            published_at = CASE WHEN ${approved} AND status = 'pending_review' THEN COALESCE(published_at, now()) ELSE published_at END,
            updated_at = now()
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "direct_message":
      updated = (await db.execute(sql`
        UPDATE direct_messages
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "hub_message":
      updated = (await db.execute(sql`
        UPDATE diaspora_hub_messages
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "request_message":
      updated = (await db.execute(sql`
        UPDATE chat_messages
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    case "circle_message":
      updated = (await db.execute(sql`
        UPDATE audio_circle_messages
        SET moderation_status = ${approved ? "approved" : "rejected"},
            moderation_reason = NULL
        WHERE id = ${id}
          AND (moderation_status IN ('held', 'pending')
            OR (moderation_status = 'approved' AND moderation_reason IS NOT NULL))
        RETURNING id
      `)).rows.length > 0;
      break;
    default:
      return res.status(400).json({ error: "Unsupported moderation content type." });
  }

  if (!updated) return res.status(404).json({ error: "Moderation item not found or already resolved." });
  await recordContentModerationEvent({
    contentType,
    contentId: id,
    actorUserId: moderatorId,
    decision: approved ? "approved" : "rejected",
    reason: approved ? "admin_review_approved" : "admin_review_rejected",
    source: "admin",
  });
  if (approved) await deliverApprovedMessage(contentType, id);
  return res.json({ ok: true, content_type: contentType, content_id: id, decision });
});

export default router;
