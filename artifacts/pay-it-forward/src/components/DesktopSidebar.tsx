/**
 * DesktopSidebar — left-rail navigation shown only on wide (lg+) viewports.
 *
 * The mobile IA (BottomNav + MobileNavDrawer + Diaspora's contextual
 * sub-nav) stays exactly as it is; this component is purely additive. On
 * narrow screens it renders nothing (`hidden lg:flex`) and BottomNav
 * continues to own navigation.
 *
 * Item list comes from lib/appNavItems.ts, shared with MobileNavDrawer so
 * the two surfaces can never drift out of sync — see that file for the
 * route-mapping notes (Dashboard vs Map, Resources deep-link, etc).
 */
import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ChevronDown, LogOut } from "lucide-react";
import { useAppContext } from "@/lib/AppContext";
import { NotificationsDrawer } from "./NotificationsDrawer";
import { getAppNavItems } from "@/lib/appNavItems";
import { useBasics } from "@/lib/basics";
import { useCommunityNotifications } from "@/components/community/useCommunityNotifications";
import { notificationBadgeCount } from "@/lib/notification-badge";
import "@/components/community/river-community-slice.css";

export function DesktopSidebar() {
  const [location] = useLocation();
  // Subscribe to query changes too: /community -> /community?tab=resources
  // keeps the same pathname, so useLocation alone would not re-render and
  // the Resources/Community highlight would go stale.
  useSearch();
  const { currentUser, logout } = useAppContext();
  const [notifOpen, setNotifOpen] = useState(false);
  const tx = useBasics();
  const [accountOpen, setAccountOpen] = useState(false);

  // Same server unread count as the BottomNav bell, so desktop/drawer
  // users also see waiting notifications without opening the drawer.
  const { unreadCount } = useCommunityNotifications();
  const username = (currentUser as (typeof currentUser & { username?: string }) | null)?.username?.trim();
  const items = getAppNavItems({
    openNotifications: () => setNotifOpen(true),
    notificationBadge: notificationBadgeCount(unreadCount, 0),
  });

  return (
    <>
      <aside
        className="nk-river-nav nk-river-desktop hidden lg:flex flex-col fixed left-0 top-0 bottom-0 w-60 border-r border-border bg-card/60 backdrop-blur z-30"
        aria-label={tx("Primary navigation")}
      >
        {/* Brand */}
        <div className="nk-river-sidebar-brand px-5 py-5 border-b border-border">
          <img src="/brand/niakofa-logo-master-128.webp" alt="" aria-hidden="true" className="nk-river-brand-mark" />
          <div>
            <strong>Niakofa</strong>
            <div className="nk-river-sidebar-tagline">{tx("Help Today. Pay It Forward Tomorrow.")}</div>
          </div>
        </div>

        {/* Account */}
        <button
          onClick={() => setAccountOpen((v) => !v)}
          className="nk-river-account flex items-center gap-3 px-5 py-4 border-b border-border hover:bg-muted/40 transition-colors text-left"
        >
          <div className="nk-river-avatar w-9 h-9 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0 text-xs font-black">
            {currentUser?.avatar_url
              ? <img src={currentUser.avatar_url} className="w-full h-full object-cover" alt="" />
              : (currentUser?.name?.[0]?.toUpperCase() ?? "?")}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-bold truncate">{currentUser?.name ?? tx("Account")}</div>
            {username && <div className="text-[11px] text-muted-foreground truncate">@{username}</div>}
          </div>
          <ChevronDown className={`w-3.5 h-3.5 text-muted-foreground shrink-0 transition-transform ${accountOpen ? "rotate-180" : ""}`} />
        </button>
        {accountOpen && (
          <div className="nk-river-account-menu px-5 py-2 border-b border-border space-y-1">
            <Link href="/profile">
              <div className="flex min-h-11 items-center text-xs font-bold py-1.5 cursor-pointer hover:text-primary">{tx("View Profile")}</div>
            </Link>
            {typeof logout === "function" && (
              <button
                onClick={() => logout()}
                className="flex min-h-11 w-full items-center gap-1.5 text-xs font-bold py-1.5 text-muted-foreground hover:text-primary"
              >
                <LogOut className="w-3.5 h-3.5" /> {tx("Log Out")}
              </button>
            )}
          </div>
        )}

        {/* Nav items */}
        <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
          {items.map((item) => {
            const active = item.isActive ? item.isActive(location) : false;
            const content = (
              <div
                className={`nk-river-nav-item flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-bold transition-colors cursor-pointer ${
                  active ? "bg-primary/15 text-primary" : "text-foreground/80 hover:bg-muted/50"
                }`}
                data-active={active}
                data-testid={item.testId}
              >
                <item.icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{tx(item.label)}</span>
                {item.badge != null && item.badge > 0 && (
                  <span
                    className="ml-auto min-w-5 h-5 px-1 rounded-full bg-[var(--river-clay)] text-[var(--river-navy)] text-[10px] font-black flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    {item.badge}
                  </span>
                )}
              </div>
            );
            if (item.href) {
              return (
                <Link key={item.key} href={item.href} aria-current={active ? "page" : undefined}>
                  {content}
                </Link>
              );
            }
            return (
              <button
                key={item.key}
                onClick={item.onClick}
                className="w-full text-left"
                aria-label={item.badge != null && item.badge > 0
                  ? `${tx(item.label)}, ${tx("{{count}} unread", { count: item.badge })}`
                  : undefined}
              >
                {content}
              </button>
            );
          })}
        </nav>
      </aside>

      <NotificationsDrawer
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
      />
    </>
  );
}
