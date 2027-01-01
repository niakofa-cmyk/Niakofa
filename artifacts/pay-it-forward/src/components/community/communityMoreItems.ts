import {
  Baby,
  Bell,
  BookOpen,
  BriefcaseBusiness,
  Globe2,
  HeartHandshake,
  Image as ImageIcon,
  Map as MapIcon,
  ShoppingBag,
  UserRound,
  Users,
  UsersRound,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { k } from "@/lib/basics";

export interface CommunityMoreItem {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
}

/**
 * The ONE Community "more" list (§11 item 2.7): the Community shell menu
 * and the Community More directory (/community/more) both render this
 * list, so an entry can never land in one surface and miss the other.
 * The Map entry leads the list — the map is the app's root screen and
 * must be reachable from inside Community chrome (owner-directed
 * 2027-01-01; the five-tab dock does not change).
 * Hubs/Diaspora/Family/Legacy/Kids stay deferred for launch
 * (feature-flags.ts): hidden from this list, routes and records preserved.
 * Labels/descriptions are English source strings marked with k(...) and
 * translated at the render site via tx(...).
 */
export function getCommunityMoreItems(): CommunityMoreItem[] {
  return [
    { href: "/", label: k("Map"), description: k("See neighbors and requests near you"), icon: MapIcon },
    { href: "/community/people", label: k("People"), description: k("Neighbors you can reach"), icon: Users },
    { href: "/community/exchange", label: k("Exchange"), description: k("Give, ask, and trade nearby"), icon: ShoppingBag },
    { href: "/notifications", label: k("Notifications"), description: k("What needs your attention"), icon: Bell },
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
    { href: "/profile", label: k("Profile"), description: k("Your identity, activity, and settings"), icon: UserRound },
  ];
}

/**
 * The More directory's view of the shared list: it keeps its
 * long-standing rule of not repeating the People/Exchange dock
 * destinations (one tap away on the dock itself). The Map entry is
 * never filtered out — it leads both surfaces.
 */
const DIRECTORY_EXCLUDED_HREFS = new Set(["/community/people", "/community/exchange"]);

export function getCommunityMoreDirectoryItems(): CommunityMoreItem[] {
  return getCommunityMoreItems().filter((item) => !DIRECTORY_EXCLUDED_HREFS.has(item.href));
}
