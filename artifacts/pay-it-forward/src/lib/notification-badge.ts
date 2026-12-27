/**
 * Bell badge total: persisted unread notifications (server count, survives
 * reload and only drops when marked read) plus live-only socket events
 * (request chat, nearby request, pledge, circle live) that never create a
 * notification row, so the two sources cannot double-count. Live-only
 * events are cleared when the drawer opens; the server count is not.
 */
export function notificationBadgeCount(serverUnread: number, liveOnlyUnread: number): number {
  const total = Math.max(0, Math.floor(serverUnread)) + Math.max(0, Math.floor(liveOnlyUnread));
  return Math.min(total, 99);
}
