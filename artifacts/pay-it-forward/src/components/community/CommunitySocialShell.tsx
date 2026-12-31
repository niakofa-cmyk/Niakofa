import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  Baby,
  BookOpen,
  Clapperboard,
  BriefcaseBusiness,
  Globe2,
  HeartHandshake,
  House,
  Image as ImageIcon,
  Search,
  ShoppingBag,
  Users,
  UsersRound,
  UserRound,
  Wrench,
  X,
} from "lucide-react";
import { NotificationsDrawer } from "@/components/NotificationsDrawer";
import { useCommunityNotifications } from "@/components/community/useCommunityNotifications";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { useAppContext } from "@/lib/AppContext";
import { k, useBasics } from "@/lib/basics";
import { RiverPatternBand } from "@/components/community/RiverPatternBand";
import "./community-social-v4.css";
import "./river-community-slice.css";

export type CommunityNavKey =
  | "home"
  | "moments"
  | "people"
  | "hubs"
  | "spirals"
  | "stories"
  | "exchange"
  | "notifications"
  | "profile"
  | "more"
  | "requests"
  | "services"
  | "circles"
  | "media"
  | "resources"
  | "pool";

interface CommunitySocialShellProps {
  active: CommunityNavKey;
  onNavigate: (key: CommunityNavKey) => void;
  onRoute: (path: string) => void;
  /** Retained for API compatibility; Spark creation belongs to the feed and Moments surfaces. */
  onCreate: () => void;
  onSearch: (value: string) => void;
  searchValue?: string;
  children: ReactNode;
}

// Launch primary dock: Home, Moments, People, Exchange, Profile.
// Labels/descriptions are English source strings rendered through tx(k(...))
// at the render site so the dock and menu follow the app language (the
// sidebar already did; the community dock was hard-coded English — item 12a).
const primaryNav = [
  { key: "home" as const, label: k("Home"), icon: House },
  { key: "moments" as const, label: k("Moments"), icon: Clapperboard },
  { key: "people" as const, label: k("People"), icon: Users },
  { key: "exchange" as const, label: k("Exchange"), icon: ShoppingBag },
  { key: "profile" as const, label: k("Profile"), icon: UserRound },
];

const menuItems = [
  { href: "/community/people", label: k("People"), description: k("Neighbors you can reach"), icon: Users },
  { href: "/community/exchange", label: k("Exchange"), description: k("Give, ask, and trade nearby"), icon: ShoppingBag },
  { href: "/notifications", label: k("Notifications"), description: k("What needs your attention"), icon: Bell },
  // Hubs/Diaspora/Family/Legacy/Kids deferred for launch (feature-flags.ts):
  // hidden from this menu, routes and records preserved.
  ...(isLaunchFeatureEnabled("diaspora")
    ? [{ href: "/community/hubs", label: k("Hubs"), description: k("Your local and diaspora communities"), icon: Globe2 }]
    : []),
  { href: "/community/requests", label: k("Requests"), description: k("Give or receive help"), icon: BriefcaseBusiness },
  { href: "/community/pool", label: k("Community Pool"), description: k("Fund pay-it-forward help"), icon: HeartHandshake },
  { href: "/community/services", label: k("Services"), description: k("Skills and offers"), icon: Wrench },
  { href: "/community/spirals", label: k("Spirals"), description: k("Live community conversations"), icon: UsersRound },
  { href: "/community/media", label: k("Media"), description: k("Photos and shared moments"), icon: ImageIcon },
  ...(isLaunchFeatureEnabled("diaspora") ? [{ href: "/diaspora", label: k("Diaspora"), description: k("Global cultural communities"), icon: Globe2 }] : []),
  ...(isLaunchFeatureEnabled("familyLegacy") ? [{ href: "/diaspora/family", label: k("Family"), description: k("Family spaces and memories"), icon: UsersRound }] : []),
  ...(isLaunchFeatureEnabled("familyLegacy") ? [{ href: "/diaspora/timeline", label: k("Legacy"), description: k("Preserve stories across generations"), icon: BookOpen }] : []),
  ...(isLaunchFeatureEnabled("kids") ? [{ href: "/kids/", label: "Niakofa Kids", description: k("Stories, imagination, and family-friendly projects"), icon: Baby }] : []),
];

function NavIcon({ item }: { item: (typeof primaryNav)[number] }) {
  const Icon = item.icon;
  return <Icon className="h-[22px] w-[22px]" strokeWidth={2.1} aria-hidden="true" />;
}

export function CommunitySocialShell({
  active,
  onNavigate,
  onRoute,
  onCreate: _onCreate,
  onSearch,
  searchValue = "",
  children,
}: CommunitySocialShellProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const { unreadCount } = useCommunityNotifications();
  const { currentUser } = useAppContext();
  const tx = useBasics();
  const placeLabel = currentUser?.city?.trim();
  const menuRef = useRef<HTMLElement>(null);
  const menuCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const restoreTarget = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFrame = window.requestAnimationFrame(() => menuCloseRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (event.key !== "Tab" || !menuRef.current) return;
      const focusable = Array.from(menuRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", onKeyDown);
      restoreTarget?.focus();
    };
  }, [menuOpen]);

  const navigate = (key: CommunityNavKey) => {
    if (key === "notifications") { onRoute("/notifications"); return; }
    if (key === "profile") {
      onRoute("/profile");
      return;
    }
    setMenuOpen(false);
    onNavigate(key);
  };

  return (
    <div className="nk-community-v4 nk-river-shell min-h-[100dvh]" data-active-nav={active}>
      <header className="nk-community-v4-header-wrap nk-river-header sticky top-0 z-40">
        <div className="nk-community-v4-header mx-auto">
          <button
            type="button"
            onClick={() => navigate("home")}
            aria-label={tx(k("Home"))}
            className="nk-community-v4-wordmark nk-river-brand text-left"
          >
            <img src="/brand/niakofa-logo-master-128.webp" alt="" aria-hidden="true" className="nk-river-brand-mark" />
            <span>
              <span className="nk-community-brand-name nk-river-brand-name">Niakofa</span>
              <span className="nk-community-brand-line nk-river-brand-line">{tx(k("The Global Village"))}</span>
            </span>
          </button>
          {placeLabel && <span className="nk-community-place nk-river-place">{placeLabel}</span>}

          <div className="nk-community-v4-search">
            <label className="relative mx-auto block max-w-[360px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={searchValue}
                onChange={(event) => onSearch(event.target.value)}
                placeholder={tx(k("Search Niakofa"))}
                aria-label={tx(k("Search Niakofa Community"))}
                className="h-11 w-full rounded-full bg-muted pl-10 pr-4 text-sm outline-none ring-0 focus:bg-background focus:ring-2 focus:ring-primary/20"
              />
            </label>
          </div>

          <div className="nk-community-v4-actions">
            <button
              type="button"
              onClick={() => setSearchOpen((value) => !value)}
              aria-label={searchOpen ? tx(k("Close Community search")) : tx(k("Search Community"))}
              aria-expanded={searchOpen}
              className="nk-community-v4-icon-button md:hidden"
            >
              <Search className="h-5 w-5" />
            </button>
            <button type="button" aria-label={unreadCount > 0 ? `Quick notifications, ${unreadCount} unread` : "Quick notifications"} aria-expanded={notificationsOpen}
              onClick={() => setNotificationsOpen(true)} className="nk-community-v4-icon-button nk-quick-bell">
              <Bell className="h-5 w-5" />
              {unreadCount > 0 && <span className="nk-bell-count" aria-label={`${unreadCount} unread notifications`}>
                {unreadCount > 9 ? "9+" : unreadCount}</span>}
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label={tx(k("Open Community menu"))}
              aria-expanded={menuOpen}
              className="nk-community-v4-icon-button"
            >
              <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden="true">
                <path d="M8.2 20.4c2.2-6.4 7.4-9.8 12.6-8.2 1.6.5 2.6 1.4 3.1 2.4-2.8-1.6-6.4-1.2-9.4 1.6-2.2 2.1-3.4 5-3.6 7.8-1.1-.9-2-2.1-2.7-3.6Z" fill="currentColor" />
                <path d="M22.6 12.2c.9-1.8.4-3.6-.8-4.2-1.1-.6-2.6.1-3.2 1.7-.4 1.1-.2 2.2.4 3 .9-.4 2.2-.6 3.6-.5Z" fill="currentColor" />
                <ellipse cx="16.2" cy="22.4" rx="3.1" ry="3.6" fill="currentColor" opacity=".85" />
              </svg>
            </button>
          </div>
        </div>

        {searchOpen && (
          <div className="border-t border-border/70 px-3 py-2 md:hidden">
            <label className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={searchValue}
                onChange={(event) => onSearch(event.target.value)}
                placeholder={tx(k("Search Niakofa"))}
                aria-label={tx(k("Search Niakofa Community"))}
                autoFocus
                className="h-11 w-full rounded-full bg-muted pl-10 pr-4 text-sm outline-none focus:bg-background"
              />
            </label>
          </div>
        )}
        <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--shell-header" />
      </header>

      <main className="nk-community-main mx-auto w-full max-w-[900px] min-w-0 px-0 sm:px-4 sm:py-5">
        <div className="w-full min-w-0">{children}</div>
      </main>

      <nav aria-label={tx(k("Community primary navigation"))} className="nk-community-dock">
        <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--community-footer" />
        {primaryNav.map((item) => {
          const selected = active === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => navigate(item.key)}
              aria-label={tx(item.label)}
              aria-current={selected ? "page" : undefined}
              data-active={selected}
              className="nk-community-v4-social-item"
            >
              <NavIcon item={item} />
              <span>{tx(item.label)}</span>
            </button>
          );
        })}
      </nav>

      {menuOpen && (
        <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={tx(k("Community menu"))}>
          <button
            type="button"
            aria-label={tx(k("Close Community menu"))}
            className="absolute inset-0 bg-black/45"
            onClick={() => setMenuOpen(false)}
          />
          <aside ref={menuRef} className="nk-community-sheet relative h-full w-[min(88vw,360px)] overflow-y-auto p-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <p className="text-[11px] font-black uppercase tracking-[0.18em] text-primary">Niakofa</p>
                <h2 className="text-xl font-black">{tx(k("Community"))}</h2>
              </div>
              <button type="button" ref={menuCloseRef} onClick={() => setMenuOpen(false)} aria-label={tx(k("Close menu"))} className="nk-community-v4-icon-button">
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="mt-4 px-2 pb-2 text-[11px] font-black uppercase tracking-[0.14em] text-muted-foreground">
              {tx(k("Niakofa features"))}
            </p>
            <div className="grid gap-1">
              {menuItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onRoute(item.href);
                    }}
                    className="flex items-center gap-3 rounded-2xl px-3 py-3 text-left hover:bg-muted"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-primary">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold">{tx(item.label)}</span>
                      <span className="block text-xs text-muted-foreground">{tx(item.description)}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-5 rounded-2xl border border-border bg-muted/40 p-4">
              <p className="text-xs font-bold">{tx(k("The dock stays simple. The village stays whole."))}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                {tx(k("Home, Moments, People, Exchange, and Profile stay on the dock. Requests, Services, Spirals, and Media stay here."))}
              </p>
            </div>
          </aside>
        </div>
      )}

      <NotificationsDrawer open={notificationsOpen} onClose={() => setNotificationsOpen(false)} />
    </div>
  );
}
