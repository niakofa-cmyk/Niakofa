import { and, eq, gt, inArray, ne, or } from "drizzle-orm";
import {
  communityStoriesTable,
  db,
  directConversationMembersTable,
  directConversationsTable,
  exchangeListingsTable,
  exchangePickupRequestsTable,
  requestsTable,
  userSettingsTable,
} from "@workspace/db";

// ── Hidden-profile direct contact ────────────────────────────────────────────
// Recipient search and the People directory already exclude profiles that
// turned discoverability off, but explicit recipient-id lookup and DM
// creation did not: anyone approved who knew or guessed an id could confirm
// a hidden profile exists (name/avatar) and initiate contact. That breaks
// the "hidden profiles don't appear" promise (ChatGPT review P1).
//
// A hidden recipient is reachable only through a legitimate prior
// relationship: an existing direct conversation, a matched help request
// (requester/helper), an Exchange pickup counterparty (buyer/seller), or a
// story-context reply to the recipient's published, unexpired story.
// Otherwise the caller gets the same generic 404 as a nonexistent user.

export type DirectContactRelationship =
  | "existing_conversation"
  | "matched_help_request"
  | "exchange_pickup_counterparty"
  | "story_reply"
  | null;

/** Pure decision (unit-tested). */
export function shouldBlockHiddenDirectContact(args: {
  profileVisible: boolean | null | undefined;
  relationship: DirectContactRelationship;
}): boolean {
  if (args.profileVisible !== false) return false;
  return args.relationship === null;
}

async function hasExistingConversation(callerId: number, recipientId: number): Promise<boolean> {
  const mine = await db
    .select({ conversation_id: directConversationMembersTable.conversation_id })
    .from(directConversationMembersTable)
    .innerJoin(
      directConversationsTable,
      eq(directConversationsTable.id, directConversationMembersTable.conversation_id),
    )
    .where(and(
      eq(directConversationMembersTable.user_id, callerId),
      eq(directConversationsTable.status, "active"),
    ));
  if (mine.length === 0) return false;
  const [shared] = await db
    .select({ conversation_id: directConversationMembersTable.conversation_id })
    .from(directConversationMembersTable)
    .where(and(
      inArray(
        directConversationMembersTable.conversation_id,
        mine.map((row) => row.conversation_id),
      ),
      eq(directConversationMembersTable.user_id, recipientId),
    ))
    .limit(1);
  return Boolean(shared);
}

async function hasMatchedHelpRequest(callerId: number, recipientId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: requestsTable.id })
    .from(requestsTable)
    .where(and(
      or(
        and(eq(requestsTable.requester_id, callerId), eq(requestsTable.helper_id, recipientId)),
        and(eq(requestsTable.requester_id, recipientId), eq(requestsTable.helper_id, callerId)),
      ),
      // Matched = a helper is assigned and the job was not cancelled.
      ne(requestsTable.status, "open"),
      ne(requestsTable.status, "cancelled"),
    ))
    .limit(1);
  return Boolean(row);
}

async function hasExchangePickupRelationship(
  callerId: number,
  recipientId: number,
  pickupRequestId?: number | null,
): Promise<boolean> {
  const [row] = await db
    .select({ id: exchangePickupRequestsTable.id })
    .from(exchangePickupRequestsTable)
    .innerJoin(
      exchangeListingsTable,
      eq(exchangeListingsTable.id, exchangePickupRequestsTable.listing_id),
    )
    .where(and(
      or(
        and(
          eq(exchangePickupRequestsTable.buyer_id, callerId),
          eq(exchangeListingsTable.seller_id, recipientId),
        ),
        and(
          eq(exchangePickupRequestsTable.buyer_id, recipientId),
          eq(exchangeListingsTable.seller_id, callerId),
        ),
      ),
      inArray(exchangePickupRequestsTable.status, ["requested", "accepted", "completed"]),
      ...(pickupRequestId
        ? [eq(exchangePickupRequestsTable.id, pickupRequestId)]
        : []),
    ))
    .limit(1);
  return Boolean(row);
}

async function hasStoryReplyRelationship(
  recipientId: number,
  storyIds: number[],
): Promise<boolean> {
  if (storyIds.length === 0) return false;
  const [row] = await db
    .select({ id: communityStoriesTable.id })
    .from(communityStoriesTable)
    .where(and(
      inArray(communityStoriesTable.id, storyIds),
      eq(communityStoriesTable.author_user_id, recipientId),
      eq(communityStoriesTable.status, "published"),
      eq(communityStoriesTable.reply_enabled, true),
      gt(communityStoriesTable.expires_at, new Date()),
    ))
    .limit(1);
  return Boolean(row);
}

/**
 * True when direct contact with `recipientId` must be refused with the
 * generic recipient-not-found response because the profile is hidden and
 * no legitimate prior relationship exists.
 */
export async function isHiddenDirectContactBlocked(args: {
  callerId: number;
  recipientId: number;
  storyIds?: number[];
  exchangePickupRequestId?: number | null;
}): Promise<boolean> {
  const [settings] = await db
    .select({ privacy_profile_visible: userSettingsTable.privacy_profile_visible })
    .from(userSettingsTable)
    .where(eq(userSettingsTable.user_id, args.recipientId))
    .limit(1);
  if (settings?.privacy_profile_visible !== false) return false;

  let relationship: DirectContactRelationship = null;
  if (await hasExistingConversation(args.callerId, args.recipientId)) {
    relationship = "existing_conversation";
  } else if (await hasMatchedHelpRequest(args.callerId, args.recipientId)) {
    relationship = "matched_help_request";
  } else if (
    await hasExchangePickupRelationship(
      args.callerId,
      args.recipientId,
      args.exchangePickupRequestId,
    )
  ) {
    relationship = "exchange_pickup_counterparty";
  } else if (await hasStoryReplyRelationship(args.recipientId, args.storyIds ?? [])) {
    relationship = "story_reply";
  }

  return shouldBlockHiddenDirectContact({
    profileVisible: settings.privacy_profile_visible,
    relationship,
  });
}
