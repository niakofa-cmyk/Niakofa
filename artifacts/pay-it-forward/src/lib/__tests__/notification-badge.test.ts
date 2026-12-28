import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { notificationBadgeCount } from "../notification-badge";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bottomNav = fs.readFileSync(
  path.join(__dirname, "../../components/BottomNav.tsx"),
  "utf8",
);
const messengerMobileHome = fs.readFileSync(
  path.join(__dirname, "../../components/messages/MessengerMobileHome.tsx"),
  "utf8",
);
const shellCss = fs.readFileSync(
  path.join(__dirname, "../../components/community/community-social-v4.css"),
  "utf8",
);

describe("notification bell badge", () => {
  test("persisted unread notifications badge even with no live events (reload)", () => {
    assert.equal(notificationBadgeCount(3, 0), 3);
  });

  test("live-only socket events add to the server count without double-counting", () => {
    assert.equal(notificationBadgeCount(3, 2), 5);
    assert.equal(notificationBadgeCount(0, 0), 0);
  });

  test("badge is capped and never negative", () => {
    assert.equal(notificationBadgeCount(90, 20), 99);
    assert.equal(notificationBadgeCount(-1, -2), 0);
  });

  test("BottomNav seeds its badge from the server notification hook", () => {
    assert.match(bottomNav, /useCommunityNotifications\(\)/);
    assert.match(bottomNav, /notificationBadgeCount\(serverUnreadCount, liveUnreadCount\)/);
    // Opening the drawer clears only live-only events; persisted unread
    // notifications stay badged until marked read.
    assert.match(bottomNav, /setLiveUnreadCount\(0\)/);
    assert.doesNotMatch(bottomNav, /setUnreadCount\(0\)/);
  });

  test("Messages mobile tabs badge unread chats and notifications", () => {
    assert.match(messengerMobileHome, /useCommunityNotifications\(\)/);
    assert.match(messengerMobileHome, /notificationBadgeCount\(serverUnreadCount, 0\)/);
    assert.match(messengerMobileHome, /items\.reduce\(\(total, item\) => total \+ item\.unreadCount, 0\)/);
    assert.match(messengerMobileHome, /tx\(k\("Chats, \{\{count\}\} unread"\), \{ count: chatsBadge \}\)/);
    assert.match(messengerMobileHome, /tx\(k\("Notifications, \{\{count\}\} unread"\), \{ count: notificationsBadge \}\)/);
  });

  test("notification history mark-read button is a full 44px tap target", () => {
    assert.match(shellCss, /\.nk-history-action \{[^}]*width: 2\.75rem; height: 2\.75rem;/);
  });
});
