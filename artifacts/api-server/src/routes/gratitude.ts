import { Router } from "express";
import { db, gratitudePostsTable, requestsTable, usersTable } from "@workspace/db";
import { desc, eq, gte, sql, and, or } from "drizzle-orm";
import { sendToUser } from "../lib/ws-hub";
import { requireApproved, requireAuth } from "../middlewares/auth";
import { communityPostLimiter } from "../middlewares/rate-limit";
import { CreateGratitudeBody, resolveGratitudeAttribution } from "../lib/gratitude-attribution";
import { logger } from "../lib/logger";
import { moderatePostText, moderationStorage } from "../lib/post-moderation";
import { recordContentModerationEvent } from "../lib/content-moderation-audit";
import { isBlockedBetween } from "../lib/user-blocks";

const router = Router();

// A private thank-you is readable only by the requester and the helper on its
// completed request. Legacy public records remain stored but are not projected.
router.get("/gratitude", requireAuth, requireApproved, async (req, res) => {
  if (req.query.hub_id !== undefined) {
    return res.status(400).json({ error: "Hub gratitude feeds are no longer available." });
  }

  const userId = req.authenticatedUserId!;
  const rows = await db
    .select({
      id: gratitudePostsTable.id,
      request_id: gratitudePostsTable.request_id,
      author_id: gratitudePostsTable.author_id,
      helper_id: gratitudePostsTable.helper_id,
      message: gratitudePostsTable.message,
      request_title: gratitudePostsTable.request_title,
      created_at: gratitudePostsTable.created_at,
    })
    .from(gratitudePostsTable)
    .innerJoin(requestsTable, eq(requestsTable.id, gratitudePostsTable.request_id))
    .where(and(
      eq(requestsTable.status, "completed"),
      eq(requestsTable.requester_id, gratitudePostsTable.author_id),
      eq(requestsTable.helper_id, gratitudePostsTable.helper_id),
      or(
        and(
          eq(gratitudePostsTable.moderation_status, "approved"),
          or(
            eq(gratitudePostsTable.author_id, userId),
            eq(gratitudePostsTable.helper_id, userId),
          ),
        ),
        and(
          eq(gratitudePostsTable.moderation_status, "held"),
          eq(gratitudePostsTable.author_id, userId),
        ),
      ),
    ))
    .orderBy(desc(gratitudePostsTable.created_at))
    .limit(50);
  return res.json(rows);
});

router.post("/gratitude", requireAuth, requireApproved, communityPostLimiter, async (req, res) => {
  const parsed = CreateGratitudeBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body", details: parsed.error.issues });
  }

  const authorId = req.authenticatedUserId!;
  const moderation = moderatePostText(parsed.data.message);
  if (moderation.blocked) {
    await recordContentModerationEvent({
      contentType: "gratitude",
      actorUserId: authorId,
      decision: "blocked",
      reason: moderation.reason,
    });
    return res.status(422).json({ error: "This thank-you cannot be accepted.", moderation_status: "blocked" });
  }
  const storedModeration = moderationStorage(moderation);
  const [author] = await db
    .select({
      name: usersTable.name,
      avatar_url: usersTable.avatar_url,
    })
    .from(usersTable)
    .where(eq(usersTable.id, authorId))
    .limit(1);
  if (!author) return res.status(401).json({ error: "User not found" });

  const [requestRow] = await db
    .select({
      requester_id: requestsTable.requester_id,
      helper_id: requestsTable.helper_id,
      title: requestsTable.title,
      status: requestsTable.status,
    })
    .from(requestsTable)
    .where(eq(requestsTable.id, parsed.data.request_id))
    .limit(1);
  const [helperRow] = requestRow?.helper_id
    ? await db.select({
      name: usersTable.name,
      approval_status: usersTable.approval_status,
      is_suspended: usersTable.is_suspended,
      trust_score: usersTable.trust_score,
      deletion_status: usersTable.deletion_status,
    })
      .from(usersTable)
      .where(eq(usersTable.id, requestRow.helper_id))
      .limit(1)
    : [undefined];
  const attribution = resolveGratitudeAttribution({
    authorId,
    body: parsed.data,
    request: requestRow ?? null,
    helper: helperRow ?? null,
  });
  if (!attribution.ok) {
    return res.status(attribution.status).json({ error: attribution.error });
  }

  // A pair matched before either side blocked the other must not make new
  // contact through a private thank-you (stored + realtime-delivered).
  // Reading thank-yous sent before the block stays open, as with
  // request-thread history. Lookup failure throws, failing closed.
  if (await isBlockedBetween(authorId, attribution.helper_id)) {
    return res.status(403).json({ error: "Messaging is blocked between these accounts." });
  }

  const existing = await db
    .select({ id: gratitudePostsTable.id })
    .from(gratitudePostsTable)
    .where(and(
      eq(gratitudePostsTable.request_id, attribution.request_id),
      eq(gratitudePostsTable.author_id, authorId),
      eq(gratitudePostsTable.helper_id, attribution.helper_id),
      gte(gratitudePostsTable.created_at, sql`NOW() - INTERVAL '24 hours'`),
    ))
    .limit(1);
  if (existing.length > 0) {
    return res.status(409).json({
      error: "Duplicate gratitude",
      message: "A private thank-you already exists for this request.",
    });
  }

  const [post] = await db
    .insert(gratitudePostsTable)
    .values({
      request_id: attribution.request_id,
      helper_id: attribution.helper_id,
      helper_name: attribution.helper_name,
      request_title: attribution.request_title,
      message: parsed.data.message,
      author_id: authorId,
      author_name: author.name,
      author_avatar: author.avatar_url,
      moderation_status: storedModeration.moderation_status,
      moderation_reason: storedModeration.moderation_reason,
    })
    .returning();
  await recordContentModerationEvent({
    contentType: "gratitude",
    contentId: post.id,
    actorUserId: authorId,
    decision: moderation.decision,
    reason: storedModeration.moderation_reason,
  });

  const privatePost = {
    id: post.id,
    request_id: attribution.request_id,
    author_id: authorId,
    helper_id: attribution.helper_id,
    message: post.message,
    request_title: attribution.request_title,
    created_at: post.created_at,
  };
  const helperMayReceiveNow = helperRow?.approval_status === "approved"
    && helperRow.is_suspended === false
    && (helperRow.trust_score == null || helperRow.trust_score > -1)
    && helperRow.deletion_status === "active";
  if (helperMayReceiveNow && moderation.decision !== "held") {
    try {
      await sendToUser(attribution.helper_id, {
        type: "new_gratitude",
        payload: privatePost,
      });
    } catch (error: unknown) {
      logger.warn(
        { errorName: error instanceof Error ? error.name : typeof error },
        "gratitude: private recipient delivery failed",
      );
    }
  }
  if (moderation.decision === "held") {
    return res.status(202).json({ ...privatePost, moderation_status: "held" });
  }
  return res.status(201).json(privatePost);
});

router.post("/gratitude/:id/like", (_req, res) => {
  return res.status(410).json({ error: "Public gratitude likes are no longer available." });
});

router.post("/gratitude/:id/promote-to-story", (_req, res) => {
  return res.status(410).json({ error: "Public gratitude sharing is no longer available." });
});

export default router;
