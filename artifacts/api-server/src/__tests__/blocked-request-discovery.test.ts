import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Blocked-pair request discovery guard. Claim/join are already barred for
 * blocked pairs; authenticated list/detail must not expose the other
 * side's name, avatar, description, or fuzzed location either.
 * Participants keep their own rows and admins keep oversight.
 */
describe("blocked-pair request discovery", () => {
  it("excludes blocked requesters/helpers from the list, participants exempt", async () => {
    const lib = await fs.readFile(new URL("../lib/user-blocks.ts", import.meta.url), "utf8");
    expect(lib).toContain("blockedRequestDiscoveryExclusion");
    // Participant exemption comes first so own rows are never hidden.
    expect(lib).toContain("${requesterIdColumn} = ${callerId} OR ${helperIdColumn} = ${callerId} OR NOT EXISTS");
    // Both block directions, against both requester and assigned helper.
    expect(lib).toContain("${directMessageBlocksTable.blocker_id} = ${callerId}");
    expect(lib).toContain("${directMessageBlocksTable.blocked_id} = ${callerId}");
    expect(lib).toContain("${directMessageBlocksTable.blocked_id} = ${helperIdColumn}");
    expect(lib).toContain("${directMessageBlocksTable.blocker_id} = ${helperIdColumn}");

    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    expect(route).toContain("if (!callerIsAdmin) {");
    expect(route).toContain("blockedRequestDiscoveryExclusion(");
  });

  it("404s detail for a blocked non-participant, participants/admins exempt", async () => {
    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const detail = route.slice(
      route.indexOf('router.get("/requests/:id"'),
      route.indexOf('router.patch("/requests/:id"'),
    );
    expect(detail).toContain("if (!hasFullAccess && (");
    expect(detail).toContain("isBlockedBetween(authenticatedUserId, request.requester_id)");
    expect(detail).toContain("isBlockedBetween(authenticatedUserId, request.helper_id)");
    expect(detail).toContain('return res.status(404).json({ error: "Not found" });');
  });

  it("keeps request alerts and realtime broadcasts from blocked non-participants", async () => {
    const lib = await fs.readFile(new URL("../lib/user-blocks.ts", import.meta.url), "utf8");
    expect(lib).toContain("blockedUserIdsAgainst");
    // Both block directions between the audience and the counterparts.
    expect(lib).toContain("inArray(directMessageBlocksTable.blocker_id, users)");
    expect(lib).toContain("inArray(directMessageBlocksTable.blocked_id, users)");

    const push = await fs.readFile(new URL("../routes/push.ts", import.meta.url), "utf8");
    expect(push).toContain("filterHelpersNotBlockedFromRequester");
    // Nearby, emergency-email, and all-helpers broadcast paths all filter.
    expect(push.match(/await filterHelpersNotBlockedFromRequester\(/g)).toHaveLength(3);

    const hub = await fs.readFile(new URL("../lib/ws-hub.ts", import.meta.url), "utf8");
    // Counterparts are the request participants plus any presence
    // subject named by the frame and any hub post author resolved from
    // the frame's post; all stay exempt from the filter.
    expect(hub).toContain("const counterpartIds = [...new Set([...participantIds, ...subjectIds, ...hubAuthorIds])]");
    expect(hub).toContain("blockedUserIdsAgainst([...approvedIds], counterpartIds)");
    // Lookup failure fails closed to counterparts only.
    expect(hub).toContain('logHandledFailure("ws.blocked-pair-lookup", err)');
  });
  it("bars blocked pairs from sending request-thread messages and attachments", async () => {
    const lib = await fs.readFile(new URL("../lib/user-blocks.ts", import.meta.url), "utf8");
    expect(lib).toContain("requestChatCounterpartId");
    expect(lib).toContain("if (callerId === requesterId) return helperId;");
    expect(lib).toContain("if (helperId !== null && callerId === helperId) return requesterId;");

    const route = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const attachments = route.slice(
      route.indexOf('router.post("/requests/:id/messages/attachments"'),
      route.indexOf('router.get("/requests/:id/messages/attachments/:attachmentId"'),
    );
    expect(attachments).toContain("requestChatCounterpartId(callerId, request.requester_id, request.helper_id)");
    expect(attachments).toContain("isBlockedBetween(callerId, attachmentCounterpartId)");
    // Block check runs before any attachment bytes are stored.
    expect(attachments.indexOf("isBlockedBetween(callerId, attachmentCounterpartId)"))
      .toBeLessThan(attachments.indexOf("putAsset("));

    const messages = route.slice(route.indexOf('router.post("/requests/:id/messages"'));
    expect(messages).toContain("requestChatCounterpartId(callerId, request.requester_id, request.helper_id)");
    expect(messages).toContain("isBlockedBetween(callerId, counterpartId)");
    // Block check runs before the message row is inserted.
    expect(messages.indexOf("isBlockedBetween(callerId, counterpartId)"))
      .toBeLessThan(messages.indexOf("insert(chatMessagesTable)"));
  });

  it("hides blocked helpers from the online-helpers live-location list", async () => {
    const route = await fs.readFile(new URL("../routes/helpers.ts", import.meta.url), "utf8");
    const online = route.slice(
      route.indexOf('router.get("/helpers/online"'),
      route.indexOf('router.get("/helpers/:id"'),
    );
    // Either-direction block lookup against the caller, self exempt via
    // the counterpart rule in blockedUserIdsAgainst.
    expect(online).toContain("blockedUserIdsAgainst(");
    expect(online).toContain("helpers.map(h => h.id)");
    expect(online).toContain("[req.authenticatedUserId!]");
    expect(online).toContain("helpers.filter(h => !blockedHelperIds.has(h.id))");
    // Blocked helpers are removed before any coordinates are fuzzed or
    // distances computed for the response.
    expect(online.indexOf("blockedHelperIds"))
      .toBeLessThan(online.indexOf("fuzzHelperCoords("));
    expect(online).toContain("const result = visibleHelpers");
  });

  it("bars blocked pairs from sending a new private thank-you", async () => {
    const route = await fs.readFile(new URL("../routes/gratitude.ts", import.meta.url), "utf8");
    const post = route.slice(
      route.indexOf('router.post("/gratitude"'),
      route.indexOf('router.post("/gratitude/:id/like"'),
    );
    expect(post).toContain("isBlockedBetween(authorId, attribution.helper_id)");
    expect(post).toContain('return res.status(403).json({ error: "Messaging is blocked between these accounts." });');
    // Block check runs before the thank-you row is inserted or delivered.
    expect(post.indexOf("isBlockedBetween(authorId, attribution.helper_id)"))
      .toBeLessThan(post.indexOf("insert(gratitudePostsTable)"));
    expect(post.indexOf("isBlockedBetween(authorId, attribution.helper_id)"))
      .toBeLessThan(post.indexOf("sendToUser("));
  });

  it("hides blocked sellers' Exchange listings from list and detail", async () => {
    const route = await fs.readFile(new URL("../routes/community-exchange.ts", import.meta.url), "utf8");
    const list = route.slice(
      route.indexOf('router.get("/community/exchange/listings",'),
      route.indexOf('router.get("/community/exchange/listings/:id"'),
    );
    // Either-direction block exclusion against the seller; own listings exempt.
    expect(list).toContain("mine ? undefined : sql`NOT EXISTS (");
    expect(list).toContain("listing_block.blocker_id = ${userId} AND listing_block.blocked_id = ${exchangeListingsTable.seller_id}");
    expect(list).toContain("listing_block.blocker_id = ${exchangeListingsTable.seller_id} AND listing_block.blocked_id = ${userId}");

    const detail = route.slice(
      route.indexOf('router.get("/community/exchange/listings/:id"'),
      route.indexOf('router.post("/community/exchange/listings",'),
    );
    expect(detail).toContain("await isBlockedBetween(req.authenticatedUserId!, listing.seller_id)");
    expect(detail).toContain('return res.status(404).json({ error: "Listing not found" });');
    // Owner keeps access to their own listing.
    expect(detail).toContain("!isOwner && (");

    // Activity alerts and the weekly digest must not push a blocked
    // seller's listing title/neighborhood either.
    expect(route).toContain("activity_block.blocker_id = ${usersTable.id} AND activity_block.blocked_id = ${listing.seller_id}");
    const scheduler = await fs.readFile(new URL("../lib/scheduler.ts", import.meta.url), "utf8");
    const digest = scheduler.slice(
      scheduler.indexOf("async function findExchangeDigestListings"),
      scheduler.indexOf("async function processExchangeDigest"),
    );
    expect(digest.match(/digest_block\.blocker_id = \$\{recipient\.id\}/g)).toHaveLength(3);
    expect(digest).toContain("digest_block.blocked_id = ${recipient.id}");
  });

  it("bars blocked pairs from starting a new tip on either tip path", async () => {
    const requests = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const walletTip = requests.slice(
      requests.indexOf('router.post("/requests/:id/tip-wallet"'),
      requests.indexOf('router.post("/requests/:id/tip",'),
    );
    expect(walletTip).toContain("isBlockedBetween(callerId, request.helper_id)");
    // Block check runs before any wallet movement or realtime delivery.
    expect(walletTip.indexOf("isBlockedBetween(callerId, request.helper_id)"))
      .toBeLessThan(walletTip.indexOf("db.transaction"));
    expect(walletTip.indexOf("isBlockedBetween(callerId, request.helper_id)"))
      .toBeLessThan(walletTip.indexOf("sendToUser("));

    const stripe = await fs.readFile(new URL("../routes/stripe.ts", import.meta.url), "utf8");
    const intent = stripe.slice(stripe.indexOf('router.post("/stripe/payment-intent"'));
    expect(intent).toContain("isBlockedBetween(req.authenticatedUserId!, targetRequest.helper_id)");
    // Block check runs before the PaymentIntent is created; the webhook
    // credit for an already-paid tip is not gated by the block.
    expect(intent.indexOf("isBlockedBetween(req.authenticatedUserId!, targetRequest.helper_id)"))
      .toBeLessThan(intent.indexOf("stripe!.paymentIntents.create"));
    const webhook = stripe.slice(stripe.indexOf('router.post("/stripe/webhook"'), stripe.indexOf('router.post("/stripe/payment-intent"'));
    expect(webhook).not.toContain("isBlockedBetween");
  });

  it("rechecks the block before accepting an Exchange pickup request", async () => {
    const exchange = await fs.readFile(new URL("../routes/community-exchange.ts", import.meta.url), "utf8");
    const accept = exchange.slice(
      exchange.indexOf('router.post("/community/exchange/pickup-requests/:id/accept"'),
      exchange.indexOf('router.post("/community/exchange/pickup-requests/:id/decline"'),
    );
    // Both block directions are checked against the buyer, inside the
    // transaction and before the accepted/reserved writes or notifications.
    expect(accept).toContain("eq(directMessageBlocksTable.blocker_id, userId), eq(directMessageBlocksTable.blocked_id, pickup.buyer_id)");
    expect(accept).toContain("eq(directMessageBlocksTable.blocker_id, pickup.buyer_id), eq(directMessageBlocksTable.blocked_id, userId)");
    expect(accept.indexOf("directMessageBlocksTable"))
      .toBeLessThan(accept.indexOf('status: "accepted"'));
    expect(accept.indexOf("directMessageBlocksTable"))
      .toBeLessThan(accept.indexOf("notifyExchangeParticipant"));
    // Decline/cancel stay open so either side can end a blocked request.
    const decline = exchange.slice(
      exchange.indexOf('router.post("/community/exchange/pickup-requests/:id/decline"'),
      exchange.indexOf('router.post("/community/exchange/pickup-requests/:id/confirm-complete"'),
    );
    expect(decline).not.toContain("directMessageBlocksTable");
  });

  it("keeps Exchange pickup pushes away from blocked pairs", async () => {
    const exchange = await fs.readFile(new URL("../routes/community-exchange.ts", import.meta.url), "utf8");
    // Stored notifications suppress blocked pairs centrally; the direct
    // pickup pushes must apply the same either-direction check, fail
    // closed on lookup error, and keep the actor's own completion push.
    const helper = exchange.slice(
      exchange.indexOf("async function pushToExchangeParticipant"),
      exchange.indexOf("const listingSelect"),
    );
    expect(helper).toContain("await isBlockedBetween(actorId, recipientId)");
    expect(helper).toContain("if (blocked) return;");
    expect(helper).toContain("actorId !== recipientId");
    expect(helper.indexOf("isBlockedBetween")).toBeLessThan(helper.indexOf("sendPushToUser(recipientId, payload)"));
    // Every pickup push (create/accept/decline/cancel/confirm) goes
    // through the helper; the only direct sendPushToUser left is the
    // activity alert, whose candidate query already excludes blocks.
    expect(exchange.match(/pushToExchangeParticipant\(/g)).toHaveLength(6);
    expect(exchange.match(/sendPushToUser\(/g)).toHaveLength(2);
    expect(exchange).toContain("activity_block.blocker_id");
  });

  it("keeps Exchange expiry notices away from blocked pairs", async () => {
    const scheduler = await fs.readFile(new URL("../lib/scheduler.ts", import.meta.url), "utf8");
    const expiry = scheduler.slice(
      scheduler.indexOf("async function notifyExpiredExchangePickups"),
      scheduler.indexOf("function haversineMiles"),
    );
    // Stored notices carry the other participant as actor so the central
    // guard suppresses them; direct pushes are skipped for a blocked pair
    // (fail closed on lookup error) while the expiry marker still sets.
    expect(expiry).toContain("pairBlocked = await isBlockedBetween(pickup.buyer_id, pickup.seller_id)");
    expect(expiry).toContain("actorUserId: pickup.seller_id");
    expect(expiry).toContain("actorUserId: pickup.buyer_id");
    expect(expiry).toContain("if (!pairBlocked) {");
    expect(expiry.indexOf("isBlockedBetween")).toBeLessThan(expiry.indexOf("sendPushToUser(pickup.buyer_id"));
    expect(expiry).toContain("expiry_notified_at: new Date()");
  });

  it("hides Story comments from blocked-pair authors", async () => {
    const lib = await fs.readFile(new URL("../lib/user-blocks.ts", import.meta.url), "utf8");
    expect(lib).toContain("export function blockedAuthorExclusion");
    const interactions = await fs.readFile(new URL("../routes/community-story-interactions.ts", import.meta.url), "utf8");
    // Comment list, its total, and the interactions count all exclude
    // authors in a blocked pair with the viewer (own comments exempt in lib).
    expect(interactions.match(/blockedAuthorExclusion\(req\.authenticatedUserId!, communityStoryCommentsTable\.author_user_id\)/g)).toHaveLength(3);
  });
  it("bars blocked-pair Story mentions and hides them from candidates", async () => {
    const stories = await fs.readFile(new URL("../routes/community-stories.ts", import.meta.url), "utf8");
    expect(stories).toContain("blockedAuthorExclusion(userId, usersTable.id)");
    const interactions = await fs.readFile(new URL("../routes/community-story-interactions.ts", import.meta.url), "utf8");
    const candidates = interactions.slice(interactions.indexOf('"/community/stories/mention-candidates"'));
    expect(candidates).toContain("blockedAuthorExclusion(userId, usersTable.id)");
  });
  it("does not resolve a blocked pair's helper profile by id", async () => {
    const helpers = await fs.readFile(new URL("../routes/helpers.ts", import.meta.url), "utf8");
    const profile = helpers.slice(
      helpers.indexOf('router.get("/helpers/:id"'),
      helpers.indexOf('router.post("/helpers/auto-assign/:requestId"'),
    );
    expect(profile).toContain("isBlockedBetween(callerId, helper.id)");
    expect(profile).toContain('return res.status(404).json({ error: "Helper not found" });');
    // Owner exempt, and the bar runs before the profile payload is built.
    expect(profile).toContain("callerId !== helper.id");
    expect(profile.indexOf("isBlockedBetween"))
      .toBeLessThan(profile.indexOf("showRewardMetrics"));
  });
  it("does not resolve a blocked pair's Story creator header", async () => {
    const stories = await fs.readFile(new URL("../routes/community-stories.ts", import.meta.url), "utf8");
    const creator = stories.slice(
      stories.indexOf('router.get("/community/stories/creator/:authorId"'),
      stories.indexOf('router.post("/community/stories/:id/archive"'),
    );
    expect(creator).toContain("!isOwner && await isBlockedBetween(userId, authorId)");
    expect(creator).toContain('return res.status(404).json({ error: "Creator not found." });');
    // Bar runs before any story rows / creator header are returned.
    expect(creator.indexOf("isBlockedBetween")).toBeLessThan(creator.indexOf("creator: { id: creator.id"));
  });

  it("hides recurring matched helpers from blocked pairs", async () => {
    const recurring = await fs.readFile(new URL("../routes/recurring.ts", import.meta.url), "utf8");
    const matched = recurring.slice(recurring.indexOf('"/recurring/matched-helpers"'));
    // Helper profile query excludes blocked pairs and the caller themself
    // before name/bio/city/distance/availability are returned.
    expect(matched).toContain("blockedAuthorExclusion(userId, usersTable.id)");
    expect(matched).toContain("ne(usersTable.id, userId)");
    expect(matched.indexOf("blockedAuthorExclusion"))
      .toBeLessThan(matched.indexOf("distance_miles"));
  });

  it("bars blocked pairs from WS request chat and typing", async () => {
    const hub = await fs.readFile(new URL("../lib/ws-hub.ts", import.meta.url), "utf8");
    // The socket path must enforce the same bar as the HTTP message
    // route: check the counterpart block (fail closed) before the
    // message row is inserted or delivered.
    const chat = hub.slice(
      hub.indexOf('(msg as { type: string }).type === "chat_message"'),
      hub.indexOf('(msg as { type: string }).type === "direct_call_invite"'),
    );
    expect(chat).toContain("requestChatCounterpartId(senderId, request.requester_id, request.helper_id)");
    expect(chat).toContain("blockedPair = await isBlockedBetween(senderId, counterpartId)");
    expect(chat).toContain("if (blockedPair) return;");
    expect(chat.indexOf("isBlockedBetween(senderId, counterpartId)"))
      .toBeLessThan(chat.indexOf("insert(chatMessagesTable)"));

    const typing = hub.slice(hub.indexOf('(msg as { type: string }).type === "typing"'));
    expect(typing).toContain("requestChatCounterpartId(senderId, request.requester_id, request.helper_id)");
    expect(typing).toContain("blockedPair = await isBlockedBetween(senderId, otherId)");
    expect(typing.indexOf("isBlockedBetween(senderId, otherId)"))
      .toBeLessThan(typing.indexOf("sendToUser(otherId"));
  });
});
