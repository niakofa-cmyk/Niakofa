/**
 * MobileNavDrawer — off-canvas drawer that's the mobile equivalent of
 * DesktopSidebar, not a persistent rail. A permanent sidebar on a phone
 * would eat width the bottom-tab pattern doesn't need to give up, so this
 * stays hidden until summoned by the hamburger trigger (rendered in
 * App.tsx) and slides away again on selection or backdrop tap.
 *
 * Shares its item list with DesktopSidebar via lib/appNavItems.ts, so the
 * two surfaces never drift out of sync even though the presentation
 * (rail vs. drawer) differs by breakpoint.
 */
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Link, useLocation, useSearch } from "wouter";
import { X, ChevronDown, LogOut } from "lucide-react";
import { useAppContext } from "@/lib/AppContext";
import { NotificationsDrawer } from "./NotificationsDrawer";
import { getAppNavItems } from "@/lib/appNavItems";
import { useBasics } from "@/lib/basics";
import { useCommunityNotifications } from "@/components/community/useCommunityNotifications";
import { notificationBadgeCount } from "@/lib/notification-badge";

export function MobileNavDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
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
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="nk-river-drawer-backdrop fixed inset-0 z-50 lg:hidden"
            onClick={onClose}
          >
            <motion.aside
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 320 }}
              className="nk-river-nav nk-river-mobile-drawer absolute left-0 top-0 bottom-0 w-72 max-w-[85vw] bg-card border-r border-border flex flex-col"
              onClick={(e) => e.stopPropagation()}
              aria-label={tx("Primary navigation")}
            >
              {/* Brand */}
              <div className="nk-river-sidebar-brand px-5 py-5 border-b border-border flex items-start justify-between">
                <div className="flex items-center gap-2">
                  <img src="/brand/niakofa-logo-master-128.webp" alt="" aria-hidden="true" className="nk-river-brand-mark" />
                  <div>
                    <strong className="nk-river-mobile-brand-name">Niakofa</strong>
                    <div className="nk-river-sidebar-tagline">{tx("Help Today. Pay It Forward Tomorrow.")}</div>
                  </div>
                </div>
                <button onClick={onClose} className="nk-river-close min-h-11 min-w-11 -mr-2 rounded-full hover:bg-muted flex items-center justify-center" aria-label={tx("Close navigation")}>
                  <X className="w-4 h-4" />
                </button>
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
                  <Link href="/profile" onClick={onClose}>
                    <div className="flex min-h-11 items-center text-xs font-bold py-1.5 cursor-pointer hover:text-primary">{tx("View Profile")}</div>
                  </Link>
                  {typeof logout === "function" && (
                    <button
                      onClick={() => { onClose(); logout(); }}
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
                      className={`nk-river-nav-item flex min-h-11 items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold transition-colors ${
                        active ? "bg-primary/15 text-primary" : "text-foreground/80"
                      }`}
                      style={{ touchAction: "manipulation" }}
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
                      <Link key={item.key} href={item.href} onClick={onClose} aria-current={active ? "page" : undefined}>
                        {content}
                      </Link>
                    );
                  }
                  return (
                    <button
                      key={item.key}
                      onClick={() => { item.onClick?.(); onClose(); }}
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
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <NotificationsDrawer
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
      />
    </>
  );
}
