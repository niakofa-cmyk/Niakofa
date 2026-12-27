/**
 * Shared primary-navigation item list.
 *
 * Single source of truth for both the desktop left sidebar
 * (components/DesktopSidebar.tsx) and the mobile nav drawer
 * (components/MobileNavDrawer.tsx), so the two surfaces can never drift out
 * of sync with each other.
 */
import {
  Map, Trees, Users, ClipboardList, Landmark, Globe2, MessageCircle, Baby,
  Sparkles, Bell, Settings, Wallet, Radio, LayoutDashboard, House, Clapperboard, ShoppingBag, UserRound,
} from "lucide-react";
import { SPIRALS_PATHS, isSpiralRoute } from "@/lib/spirals";
import { k } from "@/lib/basics";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";

export interface AppNavItem {
  key: string;
  label: string;
  icon: typeof Map;
  href?: string;
  testId?: string;
  /** Unread-count pill shown at the trailing edge; omitted/0 hides it. */
  badge?: number;
  onClick?: () => void;
  isActive?: (location: string) => boolean;
}

// wouter's useLocation() returns the pathname only (no query string), so
// query-driven sections like /community?tab=resources must read the search
// string directly or their highlight can never trigger.
function searchParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(name);
}
const onResourcesTab = (l: string) =>
  l.startsWith("/community") &&
  (searchParam("tab") === "resources" || searchParam("section") === "resources");

export function getAppNavItems(opts: { openNotifications: () => void; notificationBadge?: number }): AppNavItem[] {
  return [
    // Launch primary nav first — same five as both mobile docks.
    { key: "home", label: k("Home"), icon: House, href: "/community",
      isActive: (l) => l === "/community" },
    { key: "moments", label: k("Moments"), icon: Clapperboard, href: "/community/moments",
      isActive: (l) => l.startsWith("/community/moments") },
    { key: "people", label: k("People"), icon: Users, href: "/community/people",
      isActive: (l) => l.startsWith("/community/people") },
    { key: "exchange", label: k("Exchange"), icon: ShoppingBag, href: "/community/exchange",
      isActive: (l) => l.startsWith("/community/exchange") },
    { key: "profile", label: k("Profile"), icon: UserRound, href: "/profile",
      isActive: (l) => l.startsWith("/profile") },
    { key: "dashboard", label: k("Dashboard"), icon: LayoutDashboard, href: "/dashboard",
      isActive: (l) => l.startsWith("/dashboard") },
    { key: "map", label: k("Map"), icon: Map, href: "/", isActive: (l) => l === "/" },
    { key: "parks", label: k("Park Preview"), icon: Trees, href: "/parks", testId: "link-park-preview",
      isActive: (l) => l === "/parks" },
    { key: "community", label: k("Community"), icon: Users, href: "/community",
      isActive: (l) => l.startsWith("/community") && !onResourcesTab(l) },
    // Deferred for launch (feature-flags.ts): hidden from nav, route preserved.
    ...(isLaunchFeatureEnabled("kids")
      ? [{ key: "kids", label: "Niakofa Kids", icon: Baby, href: "/kids/", testId: "link-niakofa-kids",
          isActive: (l: string) => l.startsWith("/kids") }]
      : []),
    { key: "resources", label: k("Resources"), icon: ClipboardList, href: "/community?tab=resources",
      isActive: onResourcesTab },
    { key: "civic", label: k("Civic Engagement"), icon: Landmark, href: "/civic-needs",
      isActive: (l) => l.startsWith("/civic-needs") },
    { key: "civic-partners", label: k("Civic Partner Portal"), icon: Landmark,
      href: "/civic-portal", testId: "link-civic-partner-portal",
      isActive: (l) => l.startsWith("/civic-portal") },
    ...(isLaunchFeatureEnabled("diaspora")
      ? [{ key: "diaspora", label: k("Diaspora"), icon: Globe2, href: "/diaspora",
          // Keep the diaspora navigation active for its timeline and family routes.
          isActive: (l: string) =>
            (l.startsWith("/diaspora") && !l.startsWith("/diaspora/messages")) ||
            l.startsWith("/family") }]
      : []),
    { key: "messages", label: k("Messages"), icon: MessageCircle, href: "/messages",
      isActive: (l) => l.startsWith("/messages") || l.startsWith("/diaspora/messages") },
    { key: "spirals", label: k("Spirals"), icon: Radio, href: SPIRALS_PATHS.discovery,
      isActive: isSpiralRoute },
    { key: "wallet", label: k("Wallet"), icon: Wallet, href: "/wallet",
      isActive: (l) => l.startsWith("/wallet") },
    ...(isLaunchFeatureEnabled("nia")
      ? [{ key: "nia", label: "AI Assistant (Nia)", icon: Sparkles,
          onClick: () => window.openNia?.() }]
      : []),
    { key: "notifications", label: k("Notifications"), icon: Bell,
      badge: opts.notificationBadge,
      onClick: opts.openNotifications },
    { key: "settings", label: k("Settings"), icon: Settings, href: "/settings",
      isActive: (l) => l.startsWith("/settings") },
  ];
}
