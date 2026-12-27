import { db, contentModerationAuditTable } from "@workspace/db";
import { logger } from "./logger";

export type ModeratedContentType =
  | "request"
  | "recurring_request"
  | "community_post"
  | "community_comment"
  | "community_story"
  | "community_story_comment"
  | "exchange_listing"
  | "exchange_spark"
  | "gratitude"
  | "griot_story"
  | "direct_message"
  | "hub_message"
  | "request_message"
  | "circle_message";

export type ModerationAuditDecision =
  | "blocked"
  | "held"
  | "live_flagged"
  | "live"
  | "approved"
  | "rejected";

export async function recordContentModerationEvent(input: {
  contentType: ModeratedContentType;
  contentId?: number | null;
  actorUserId?: number | null;
  decision: ModerationAuditDecision;
  reason?: string | null;
  source?: "automated" | "admin";
}): Promise<boolean> {
  try {
    await db.insert(contentModerationAuditTable).values({
      content_type: input.contentType,
      content_id: input.contentId ?? null,
      actor_user_id: input.actorUserId ?? null,
      decision: input.decision,
      reason: input.reason ?? null,
      source: input.source ?? "automated",
    });
    return true;
  } catch (error) {
    logger.error({
      contentType: input.contentType,
      contentId: input.contentId ?? null,
      actorUserId: input.actorUserId ?? null,
      decision: input.decision,
      errorName: error instanceof Error ? error.name : typeof error,
    }, "content moderation audit write failed");
    return false;
  }
}
