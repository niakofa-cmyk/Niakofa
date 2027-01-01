import { Link } from "wouter";
import { getCommunityMoreDirectoryItems } from "@/components/community/communityMoreItems";
import { k, useBasics } from "@/lib/basics";

export function CommunityMoreDirectory() {
  const tx = useBasics();
  // §11 item 2.7: this directory and the Community shell menu render the
  // ONE shared list from communityMoreItems.ts (Map entry first) — the
  // two "more" surfaces can no longer diverge.
  const items = getCommunityMoreDirectoryItems();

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
