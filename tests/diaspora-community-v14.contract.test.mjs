import { readFile } from "node:fs/promises";
import { strict as assert } from "node:assert";

const root = new URL("../", import.meta.url);
async function source(path) {
  return readFile(new URL(path, root), "utf8");
}

const nav = await source("artifacts/pay-it-forward/src/lib/appNavItems.ts");
const app = await source("artifacts/pay-it-forward/src/App.tsx");
const gratitude = await source("artifacts/api-server/src/routes/gratitude.ts");
const community = await source("artifacts/pay-it-forward/src/pages/community.tsx");
const communityHome = await source("artifacts/pay-it-forward/src/components/community/CommunityHomeView.tsx");
const communityStories = await source("artifacts/pay-it-forward/src/components/community/CommunityStoriesView.tsx");
const communityContract = await source("artifacts/pay-it-forward/src/components/community/CommunityExperienceContract.ts");
const communityMigration = await source("artifacts/pay-it-forward/src/components/community/CommunityMomentsMigration.ts");
const communityExchange = await source("artifacts/pay-it-forward/src/components/community/CommunityExchangeView.tsx");
const communityStoryRail = await source("artifacts/pay-it-forward/src/components/community/CommunityStoryRail.tsx");
const communityDiscovery = await source("artifacts/pay-it-forward/src/components/community/CommunityDiscoveryViews.tsx");
const hubFeedPanel = await source("artifacts/pay-it-forward/src/components/community/HubCommunityFeedPanel.tsx");
const messageTabs = await source("artifacts/pay-it-forward/src/components/messages/MessageTypeTabs.tsx");
const hubPanel = await source("artifacts/pay-it-forward/src/components/messages/HubMessagesPanel.tsx");
const hubRoute = await source("artifacts/api-server/src/routes/diaspora-hub-messages.ts");

assert.match(nav, /href: "\/messages"/);
assert.match(nav, /l\.startsWith\("\/messages"\)/);
assert.match(app, /<Route path="\/diaspora\/messages" component=\{MessagesPage\} \/>/);
assert.match(gratitude, /router\.get\("\/gratitude", requireAuth, requireApproved/);
assert.match(gratitude, /Hub gratitude feeds are no longer available/);
assert.match(gratitude, /eq\(requestsTable\.status, "completed"\)/);
assert.match(gratitude, /eq\(requestsTable\.requester_id, gratitudePostsTable\.author_id\)/);
assert.match(gratitude, /eq\(requestsTable\.helper_id, gratitudePostsTable\.helper_id\)/);
assert.match(gratitude, /eq\(gratitudePostsTable\.author_id, userId\)/);
assert.match(gratitude, /eq\(gratitudePostsTable\.helper_id, userId\)/);
assert.match(gratitude, /sendToUser\(attribution\.helper_id/);
assert.match(gratitude, /Public gratitude likes are no longer available/);
assert.match(gratitude, /Public gratitude sharing is no longer available/);
assert.doesNotMatch(gratitude, /broadcast\(/);
assert.doesNotMatch(communityDiscovery, /feed\.gratitude/);
assert.doesNotMatch(hubFeedPanel, /gratitude/i);
assert.match(communityStories, /CommunityMomentsView/);
assert.match(communityContract, /primaryNavigation: \["home", "moments", "people", "exchange", "notifications", "profile"\]/);
assert.match(communityContract, /stories: "\/community\/stories"/);
assert.match(communityContract, /circles: "\/community\/circles"/);
assert.match(communityContract, /function canonicalCommunityRoute/);
assert.match(communityMigration, /function canonicalCommunitySectionRoute/);
assert.match(communityContract, /exchange: "\/community\/exchange"/);
assert.match(communityExchange, /Niakofa Exchange/);
assert.match(communityExchange, /Set your local area/);
assert.match(communityExchange, /Search listings/);
assert.match(
  communityExchange,
  /tx\(k\("Step \{\{step\}\} of \{\{count\}\}"\), \{ step: postStep, count: 3 \}\)/,
);
assert.match(communityExchange, /Report a safety concern/);
assert.match(community, /normalizedSection === "exchange" && <CommunityExchangeView \/>/);
assert.match(communityStoryRail, /const query = hubId \? `\?hubId=\$\{encodeURIComponent\(String\(hubId\)\)\}` : ""/);
assert.match(communityStoryRail, /fetch\(`\/api\/community\/stories\$\{query\}/);
assert.match(community, /\.finally\(\(\) => \{\s+if \(!cancelled\) setDefaultHubResolved\(true\);/);
assert.match(community, /normalizedSection === "moments" && hasExplicitCommunityMomentsAudience\(search\)/);
assert.match(community, /const effectiveHubId = communityMomentsAudience \? null : hubContextId \?\? defaultHubId;/);
assert.match(communityHome, /hubId === null/);
assert.match(messageTabs, /label: "Direct"/);
assert.match(messageTabs, /label: "Hubs"/);
assert.doesNotMatch(hubPanel, /Home Hub/);
assert.match(hubRoute, /Approved Hub membership is required to send a message as this Hub/);
assert.match(hubRoute, /target_membership_not_required: true/);

// eslint-disable-next-line no-console -- contract runners report a concise pass marker.
console.log("V14 contract checks passed.");