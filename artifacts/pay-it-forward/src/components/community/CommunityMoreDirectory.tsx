import { Baby, BookOpen, BriefcaseBusiness, Globe2, Image as ImageIcon, UserRound, UsersRound, Wrench } from "lucide-react";
import { Link } from "wouter";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { k, useBasics } from "@/lib/basics";

export function CommunityMoreDirectory() {
  const tx = useBasics();
  const items = [
    // Hubs/Diaspora/Family/Legacy/Kids deferred for launch (feature-flags.ts):
    // hidden from this menu, routes and records preserved.
    ...(isLaunchFeatureEnabled("diaspora")
      ? [{ href: "/community/hubs", label: k("Hubs"), description: k("Your local and diaspora communities"), icon: Globe2 }]
      : []),
    { href: "/community/requests", label: k("Requests"), description: k("Give or receive help"), icon: BriefcaseBusiness },
    { href: "/community/services", label: k("Services"), description: k("Skills and offers"), icon: Wrench },
    { href: "/community/spirals", label: k("Spirals"), description: k("Live conversations"), icon: UsersRound },
    { href: "/community/media", label: k("Media"), description: k("Photos and shared moments"), icon: ImageIcon },
    ...(isLaunchFeatureEnabled("diaspora") ? [{ href: "/diaspora", label: k("Diaspora"), description: k("Global cultural communities"), icon: Globe2 }] : []),
    ...(isLaunchFeatureEnabled("familyLegacy") ? [{ href: "/diaspora/family", label: k("Family"), description: k("Family spaces and memories"), icon: UsersRound }] : []),
    ...(isLaunchFeatureEnabled("familyLegacy") ? [{ href: "/diaspora/timeline", label: k("Legacy"), description: k("Preserve stories across generations"), icon: BookOpen }] : []),
    ...(isLaunchFeatureEnabled("kids") ? [{ href: "/kids/", label: "Niakofa Kids", description: k("Stories, imagination, and family-friendly projects"), icon: Baby }] : []),
    { href: "/profile", label: k("Profile"), description: k("Your identity, activity, and settings"), icon: UserRound },
  ];

  return (
    <div className="grid gap-3 px-3 pb-4 sm:px-0">
      <div className="px-1">
        <p className="text-[11px] font-black uppercase tracking-[0.18em] text-primary">{tx(k("Community"))}</p>
        <h2 className="mt-1 text-xl font-black">{tx(k("Explore more"))}</h2>
      </div>
      <div className="grid gap-2 grid-cols-1 sm:grid-cols-2">
        {items.map(item => (
          <Link key={item.href} href={item.href} className="flex items-center gap-3 p-3 rounded-2xl bg-card border border-border hover:border-primary/50 transition">
             <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted">
               <item.icon className="h-5 w-5 text-primary" />
             </div>
             <div>
               <div className="font-bold text-sm">{tx(item.label)}</div>
               <div className="text-[11px] text-muted-foreground">{tx(item.description)}</div>
             </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
