import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe("Community Social V4 architecture", () => {
  const shell = fs.readFileSync(
    path.join(__dirname, "../../components/community/CommunitySocialShell.tsx"),
    "utf8",
  );
  const shellCss = fs.readFileSync(
    path.join(__dirname, "../../components/community/community-social-v4.css"),
    "utf8",
  );
  const app = fs.readFileSync(path.join(__dirname, "../../App.tsx"), "utf8");
  // §11 item 2.7: the menu item list lives in communityMoreItems.ts,
  // shared by the shell menu and the More directory.
  const sharedMore = fs.readFileSync(
    path.join(__dirname, "../../components/community/communityMoreItems.ts"),
    "utf8",
  );

  test("primary Community navigation is a dock, with the other destinations in the menu", () => {
    assert.match(shellCss, /\.nk-community-dock/);
    assert.equal((shell.match(/key: "/g) || []).length >= 3, true);
    assert.match(shell, /aria-label=\{tx\(item\.label\)\}/);
    assert.match(sharedMore, /icon: BookOpen/);
    assert.match(shell, /icon: Users\b/);
    assert.match(sharedMore, /icon: Globe2/);
    assert.match(sharedMore, /icon: Bell/);
    assert.match(shell, /icon: ShoppingBag/);
    assert.match(shell, /icon: Clapperboard/);
    assert.match(shell, /icon: House/);
    assert.match(shell, /icon: UserRound/);
    assert.match(shell, /key: "profile" as const/);
  });

  test("Hub post updates remain on the canonical realtime contract", () => {
    const wsClient = fs.readFileSync(path.join(__dirname, "../wsClient.ts"), "utf8");
    const feed = fs.readFileSync(path.join(__dirname, "../../components/community/HubCommunityFeedPanel.tsx"), "utf8");
    assert.match(feed, /hub_community_post_updated/);
    assert.match(wsClient, /hub_community_post_updated/);
  });

  test("there is no persistent Feed/Requests/More text-tab bar", () => {
    assert.doesNotMatch(shell, /contentNavItems/);
    assert.doesNotMatch(shell, /label: "Feed"/);
    assert.doesNotMatch(shell, /\{item\.label\}\s*<\/button>/);
    assert.doesNotMatch(shell, /More Community destinations/);
  });

  test("secondary Niakofa systems are moved into a menu", () => {
    assert.match(shell, /menuItems/);
    assert.match(sharedMore, /\/community\/requests/);
    assert.match(sharedMore, /\/community\/services/);
    assert.match(sharedMore, /\/community\/spirals/);
    assert.match(sharedMore, /\/community\/media/);
    assert.match(sharedMore, /\/diaspora/);
  });

  test("gratitude is a completion-linked private message, not a public feed capability", () => {
    const moments = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityMomentsView.tsx"), "utf8");
    const gratitudeModal = fs.readFileSync(path.join(__dirname, "../../components/GratitudeModal.tsx"), "utf8");
    const hubFeed = fs.readFileSync(path.join(__dirname, "../../components/community/HubCommunityFeedPanel.tsx"), "utf8");
    assert.doesNotMatch(moments, /gratitude|Gratitude/);
    assert.match(gratitudeModal, /Send a private thank-you/);
    assert.match(gratitudeModal, /request_id:/);
    assert.doesNotMatch(gratitudeModal, /helper_id|author_id|request_title:/);
    assert.doesNotMatch(hubFeed, /gratitude|Gratitude/);
  });

  test("the no-Hub state offers a path into Diaspora", () => {
    const home = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityHomeView.tsx"), "utf8");
    assert.match(home, /href="\/diaspora"/);
    assert.match(home, /Explore Diaspora/);
  });

  test("Community owns its social chrome instead of duplicating global navigation", () => {
    assert.match(app, /isCommunitySurface/);
    assert.match(app, /isCommunityHome/);
    assert.match(app, /isMessages \|\| isDiasporaMessages \|\| isCommunitySurface \|\| isCommunityHome/);
  });

  test("Community menu supports keyboard dismissal and focus containment", () => {
    assert.match(shell, /event\.key === "Escape"/);
    assert.match(shell, /event\.key !== "Tab"/);
    assert.match(shell, /menuCloseRef\.current\?\.focus/);
    assert.match(shell, /restoreTarget\?\.focus/);
  });
});
