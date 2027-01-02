import { useEffect } from "react";
import { useLocation } from "wouter";
import { Clock3, Home, Repeat } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Safe landing for direct links into a launch-deferred area
 * (Diaspora/Hubs, Family Legacy — DeAndre approved 2026-12-27) and for
 * the retired in-app /kids paths (Niakofa Kids is a separate product
 * since 2027-01-02; its old links land here and never open a Kids surface).
 *
 * Deferral is not deletion: existing records stay preserved, but while the
 * flag is off this page offers no forms, launchers, uploads, or collection
 * of new data, and it is marked noindex so deferred surfaces stay out of
 * search results.
 */
export function DeferredFeaturePage({ title }: { title: string }) {
  const [, setLocation] = useLocation();

  useEffect(() => {
    document.title = `${title} — Coming later | Niakofa`;
    let robots = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    const created = !robots;
    const previous = robots?.getAttribute("content") ?? null;
    if (!robots) {
      robots = document.createElement("meta");
      robots.name = "robots";
      document.head.append(robots);
    }
    robots.setAttribute("content", "noindex, nofollow");
    return () => {
      if (created) robots?.remove();
      else if (previous !== null) robots?.setAttribute("content", previous);
    };
  }, [title]);

  return (
    <div className="min-h-[100dvh] w-full flex items-center justify-center bg-background px-6 py-12">
      <div className="flex flex-col items-center text-center max-w-sm">
        <div className="w-20 h-20 rounded-full bg-primary/10 border-2 border-primary/30 flex items-center justify-center mb-6">
          <Clock3 className="w-10 h-10 text-primary" aria-hidden="true" />
        </div>
        <h1 className="text-3xl font-black text-foreground mb-2">{title}</h1>
        <p className="text-lg font-semibold text-foreground mb-2">Coming later</p>
        <p className="text-sm text-muted-foreground mb-8 leading-relaxed">
          This part of Niakofa is paused while we finish the launch basics —
          Community, Exchange, and help requests. Anything already saved here
          stays preserved, and this area will return when it is ready.
        </p>
        <div className="flex flex-col gap-3 w-full">
          <Button
            className="w-full h-12 font-black gap-2"
            onClick={() => setLocation("/community")}
          >
            <Home className="w-4 h-4" aria-hidden="true" />
            Go to Community
          </Button>
          <Button
            variant="outline"
            className="w-full h-12 font-semibold gap-2"
            onClick={() => setLocation("/community?tab=exchange")}
          >
            <Repeat className="w-4 h-4" aria-hidden="true" />
            Open Exchange
          </Button>
        </div>
      </div>
    </div>
  );
}
