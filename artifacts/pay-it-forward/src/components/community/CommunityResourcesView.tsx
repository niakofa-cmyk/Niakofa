import { useMemo, useState } from "react";
import { Link } from "wouter";
import { ClipboardList, Clock, ExternalLink, Loader2, MapPin, Phone, Search } from "lucide-react";
import { useAppContext } from "@/lib/AppContext";
import { formatOpenHours } from "@/lib/open-hours";
import { useCivicResources } from "@/hooks/useCivicResources";
import { k, useBasics } from "@/lib/basics";

/**
 * Resources section for /community?tab=resources (and /community/resources).
 * Previously the nav deep-link landed on Community home because "resources"
 * was not a recognized section, so the tab parameter was silently ignored.
 */
export function CommunityResourcesView() {
  const { myLocation } = useAppContext();
  const tx = useBasics();
  const { data, loading, hasLocation } = useCivicResources(myLocation);
  const [query, setQuery] = useState("");

  const resources = useMemo(() => {
    const all = data?.resources ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((r) =>
      [r.org_name, r.description, r.category, r.city, r.county]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q)),
    );
  }, [data, query]);

  return (
    <section className="space-y-4" aria-label={tx(k("Community resources"))}>
      <header className="space-y-1 px-1">
        <h2 className="flex items-center gap-2 text-xl font-black tracking-tight">
          <ClipboardList className="h-5 w-5 text-primary" aria-hidden="true" />
          {tx(k("Resources"))}
        </h2>
        <p className="text-sm text-muted-foreground">
          {data?.place_name && data.place_name !== "location required"
            ? tx(k("Local resources near {{place}}."), { place: data.place_name })
            : tx(k("Local resources for your area."))}
        </p>
      </header>

      <label className="flex items-center gap-2 rounded-xl border border-border bg-background px-3">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">{tx(k("Search resources"))}</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={tx(k("Search food, housing, health…"))}
          className="h-11 w-full bg-transparent text-sm outline-none"
          data-testid="input-resources-search"
        />
      </label>

      {!hasLocation && (
        <div className="rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground">
          <p className="font-bold text-foreground">{tx(k("Location needed"))}</p>
          <p className="mt-1">
            {tx(k("Resources are matched to your area. Open the"))}{" "}
            <Link href="/" className="font-bold text-primary underline">{tx(k("map"))}</Link>{" "}
            {tx(k("and allow location, then come back here."))}
          </p>
        </div>
      )}

      {hasLocation && loading && !data && (
        <p className="flex items-center gap-2 px-1 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {tx(k("Finding resources near you…"))}
        </p>
      )}

      {hasLocation && data && resources.length === 0 && (
        <div className="rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground">
          <p className="font-bold text-foreground">{tx(k("No resources found"))}</p>
          <p className="mt-1">
            {query.trim()
              ? tx(k("Nothing matches that search yet. Try a broader term."))
              : tx(k("No resources are listed for this area yet."))}
          </p>
        </div>
      )}

      <ul className="space-y-3">
        {resources.map((resource) => (
          <li key={resource.id} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-black leading-snug">{resource.org_name}</h3>
              <span className="flex shrink-0 flex-wrap justify-end gap-1.5">
                {resource.category && (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary">
                    {resource.category}
                  </span>
                )}
                {resource.coverage_status === "verified" && (
                  <span className="rounded-full bg-green-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-green-500">
                    {tx(k("Verified listing"))}
                  </span>
                )}
              </span>
            </div>
            {resource.description && (
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{resource.description}</p>
            )}
            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
              {(resource.address || resource.city) && (
                <p className="flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {[resource.address, resource.city, resource.state].filter(Boolean).join(", ")}
                </p>
              )}
              {formatOpenHours(resource.open_hours) && (
                <p className="flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {formatOpenHours(resource.open_hours)}
                </p>
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {resource.url && (
                <a
                  href={resource.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-black text-primary-foreground hover:bg-primary/90"
                >
                  {tx(k("Visit"))} <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
              {resource.phone && (
                <a
                  href={`tel:${resource.phone}`}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-bold hover:bg-muted"
                >
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" /> {resource.phone}
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
