/**
 * Dashboard — a distinct hub page, separate from Map (which stays Home/"/").
 * Route: /dashboard
 *
 * Everything rendered here comes from real, existing endpoints:
 *   - Personal stats come straight off currentUser (same fields profile.tsx
 *     already uses: trust_score, help_count, goodwill_score). Benevolence is
 *     an honor record, never a dollar balance (§11 item 4 / §14), so the
 *     first stat card is the Honor Record (neighbors helped), linking to the
 *     wallet page's honor-record view — no benevolence dollars here.
 *   - "My Recent Activity" merges GET /requests?requester_id= and
 *     GET /requests?helper_id= (real personal request history)
 *   - "My Community Pool" comes from GET /pool/my-stats (member-scoped ledger totals)
 *   - "Diaspora Activity" comes from GET /diaspora/activity (real family
 *     memory feed) when the user belongs to a family space; hidden otherwise
 * No invented data, no placeholder numbers.
 */
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import {
  Users, Map as MapIcon, Globe2, Landmark, Radio,
  Settings as SettingsIcon, ChevronRight, Loader2, Heart, Sparkles, ArrowRight,
} from "lucide-react";
import { useAppContext } from "@/lib/AppContext";
import { SPIRALS_PATHS } from "@/lib/spirals";
import { authHeaders } from "@/lib/auth";
import { useBasics } from "@/lib/basics";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";

interface RequestRow {
  id: number;
  title: string;
  status: string;
  category: string;
  created_at: string;
  requester_id: number;
  helper_id: number | null;
}

interface DiasporaActivity {
  type: string;
  title: string;
  time: string;
  family_id: number;
}

interface PoolStats {
  balance: number;
  community_name?: string;
}

const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

export default function DashboardPage() {
  const { currentUser } = useAppContext();
  const [, setLocation] = useLocation();
  const [myRequests, setMyRequests] = useState<RequestRow[]>([]);
  const [diasporaActivity, setDiasporaActivity] = useState<DiasporaActivity[]>([]);
  const [pool, setPool] = useState<PoolStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [activityLoadFailed, setActivityLoadFailed] = useState(false);
  const [poolLoadFailed, setPoolLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const tx = useBasics();

  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;

    setLoading(true);
    (async () => {
      // A failed load must not render as "no requests yet" / a missing pool
      // card: track failures separately from genuinely empty results.
      const loadRequests = async (query: string): Promise<RequestRow[] | null> => {
        try {
          const r = await fetch(`${base}/api/requests?${query}&limit=5`, { headers: authHeaders() });
          if (!r.ok) return null;
          const data: unknown = await r.json();
          return Array.isArray(data) ? (data as RequestRow[]) : null;
        } catch {
          return null;
        }
      };
      try {
        const [asRequester, asHelper, activity, poolStats] = await Promise.all([
          loadRequests(`requester_id=${currentUser.id}`),
          loadRequests(`helper_id=${currentUser.id}`),
          fetch(`${base}/api/diaspora/activity`, { headers: authHeaders() })
            .then(r => (r.ok ? r.json() : { activities: [] })).catch(() => ({ activities: [] })),
          fetch(`${base}/api/pool/my-stats`, { headers: authHeaders() })
            // 404 = not assigned to a pool yet (legitimately no card);
            // any other failure is a load failure, not an empty pool.
            .then(async r => (r.ok ? (await r.json() as PoolStats | null) : r.status === 404 ? null : undefined))
            .catch(() => undefined),
        ]);

        if (cancelled) return;

        setActivityLoadFailed(asRequester === null || asHelper === null);
        const merged: RequestRow[] = [...(asRequester ?? []), ...(asHelper ?? [])]
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
          .slice(0, 6);

        setMyRequests(merged);
        setDiasporaActivity((activity?.activities ?? []).slice(0, 4));
        setPoolLoadFailed(poolStats === undefined);
        setPool(poolStats ?? null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [currentUser, reloadTick]);

  if (!currentUser) return null;

  const stats = [
    { label: tx("Honor Record"), value: `${currentUser.help_count ?? 0}`, icon: Heart, onClick: () => setLocation("/wallet") },
    { label: tx("Trust Score"), value: `${(currentUser.trust_score ?? 0).toFixed(0)}%`, icon: Sparkles, onClick: undefined as (() => void) | undefined },
    { label: tx("Goodwill"), value: `${currentUser.goodwill_score ?? 0}`, icon: Sparkles, onClick: undefined as (() => void) | undefined },
  ].filter(({ label }) => isLaunchFeatureEnabled("rewards") || (label !== tx("Trust Score") && label !== tx("Goodwill")));

  const quickLinks = [
    { key: "community", label: tx("Community"), desc: tx("Feed, heroes, resources & more"), icon: Users, href: "/community" },
    { key: "map", label: tx("Map"), desc: tx("Nearby requests & live help"), icon: MapIcon, href: "/" },
    { key: "diaspora", label: tx("Diaspora"), desc: tx("Family spaces, DNA, heritage"), icon: Globe2, href: "/diaspora" },
    { key: "civic", label: tx("Civic Engagement"), desc: tx("Local needs & civic tasks"), icon: Landmark, href: "/civic-needs" },
    { key: "spirals", label: tx("Spirals"), desc: tx("Live audio community rooms"), icon: Radio, href: SPIRALS_PATHS.discovery },
    { key: "settings", label: tx("Settings"), desc: tx("Account & Niakofa preferences"), icon: SettingsIcon, href: "/settings" },
  ];

  return (
    <div className="min-h-screen bg-background pb-24 lg:pb-8">
      <div className="max-w-5xl mx-auto px-4 pt-8 lg:pt-10 space-y-8">
        {/* Welcome header */}
        <div>
          <div className="text-xs font-black uppercase tracking-widest text-primary/80">{tx("Dashboard")}</div>
          <h1 className="text-2xl font-black mt-1">{tx("Welcome back, {{name}}", { name: currentUser.name?.split(" ")[0] ?? tx("friend") })}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {tx("Help Today, Pay It Forward Tomorrow — here's what's happening across Niakofa.")}
          </p>
        </div>

        {/* Quick stats */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {stats.map((s) => (
            <button
              key={s.label}
              onClick={s.onClick}
              disabled={!s.onClick}
              className={`text-left p-4 bg-card border border-border rounded-2xl ${s.onClick ? "hover:border-primary/40 cursor-pointer" : ""}`}
            >
              <s.icon className="w-4 h-4 text-primary mb-2" />
              <div className="text-lg font-black">{s.value}</div>
              <div className="text-xs text-muted-foreground">{s.label}</div>
            </button>
          ))}
        </div>

        {/* Quick access grid */}
        <div>
          <div className="text-xs font-black uppercase tracking-widest text-muted-foreground mb-3">{tx("Quick Access")}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {quickLinks.map((q) => (
              <button
                key={q.key}
                onClick={() => setLocation(q.href)}
                className="flex items-center gap-3 p-4 bg-card border border-border rounded-2xl text-left hover:border-primary/40 transition-colors"
              >
                <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                  <q.icon className="w-5 h-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-bold">{q.label}</div>
                  <div className="text-xs text-muted-foreground truncate">{q.desc}</div>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* My recent activity */}
            <div>
              <div className="text-xs font-black uppercase tracking-widest text-muted-foreground mb-3">
                {tx("My Recent Activity")}
              </div>
              {activityLoadFailed && myRequests.length === 0 ? (
                <div className="p-4 bg-card border border-destructive/30 rounded-2xl text-sm" role="alert">
                  <p className="text-muted-foreground">{tx("Couldn't load your recent activity — that doesn't mean you have no requests.")}</p>
                  <button type="button" onClick={() => setReloadTick(t => t + 1)} className="mt-3 inline-flex min-h-11 items-center rounded-xl border border-border px-4 py-2 text-sm font-bold hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary">
                    {tx("Try again")}
                  </button>
                </div>
              ) : !activityLoadFailed && myRequests.length === 0 ? (
                <div className="p-4 bg-card border border-border rounded-2xl text-sm text-muted-foreground">
                  {tx("No requests yet — head to the Map to ask for or offer help.")}
                </div>
              ) : (
                <div className="space-y-2">
                  {activityLoadFailed && myRequests.length > 0 && (
                    <div className="flex items-center justify-between gap-3 p-3 bg-card border border-destructive/30 rounded-xl text-sm" role="alert">
                      <span className="text-muted-foreground">{tx("Some activity couldn't load — showing what we could reach.")}</span>
                      <button type="button" onClick={() => setReloadTick(t => t + 1)} className="inline-flex min-h-11 shrink-0 items-center rounded-xl border border-border px-3 py-2 text-sm font-bold hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary">
                        {tx("Try again")}
                      </button>
                    </div>
                  )}
                  {myRequests.map((r) => (
                    <button
                      key={r.id}
                      onClick={() => setLocation(`/request/${r.id}/view`)}
                      className="w-full flex items-center justify-between gap-3 p-3 bg-card border border-border rounded-xl text-left hover:border-primary/40 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-bold truncate">{r.title}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {r.requester_id === currentUser.id ? tx("You requested") : tx("You helped")} · {tx(r.status.replace(/_/g, " "))}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Diaspora (deferred) + Community Pool */}
            <div className="space-y-6">
              {isLaunchFeatureEnabled("diaspora") && (
              <div>
                <div className="text-xs font-black uppercase tracking-widest text-muted-foreground mb-3">
                  {tx("Diaspora Activity")}
                </div>
                {diasporaActivity.length === 0 ? (
                  <button
                    onClick={() => setLocation("/diaspora")}
                    className="w-full flex items-center justify-between gap-3 p-4 bg-card border border-border rounded-2xl text-left hover:border-primary/40 transition-colors"
                  >
                    <div>
                      <div className="text-sm font-bold">{tx("Start your Family Space")}</div>
                      <div className="text-xs text-muted-foreground">{tx("Preserve memories, oral histories & your family tree")}</div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-primary shrink-0" />
                  </button>
                ) : (
                  <div className="space-y-2">
                    {diasporaActivity.map((a, i) => (
                      <button
                        key={i}
                        onClick={() => setLocation(`/diaspora/vault/${a.family_id}`)}
                        className="w-full flex items-center justify-between gap-3 p-3 bg-card border border-border rounded-xl text-left hover:border-primary/40 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-bold truncate">{a.title}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {a.type === "oral_history" ? tx("Oral history") : tx("Memory")}
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
              )}

              {poolLoadFailed && !pool ? (
                <div className="p-4 bg-card border border-destructive/30 rounded-2xl text-sm" role="alert">
                  <p className="text-muted-foreground">{tx("Couldn't load your community pool — your balance hasn't changed.")}</p>
                  <button type="button" onClick={() => setReloadTick(t => t + 1)} className="mt-3 inline-flex min-h-11 items-center rounded-xl border border-border px-4 py-2 text-sm font-bold hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary">
                    {tx("Try again")}
                  </button>
                </div>
              ) : pool && (
                <button
                  onClick={() => setLocation("/community/pool")}
                  className="w-full flex items-center justify-between gap-3 p-4 bg-gradient-to-br from-primary/15 to-background border border-primary/30 rounded-2xl text-left hover:border-primary/50 transition-colors"
                >
                  <div>
                    <div className="text-xs font-black uppercase tracking-widest text-primary/80">
                      {pool.community_name ?? tx("My Community Pool")}
                    </div>
                    <div className="text-lg font-black mt-1">${pool.balance.toFixed(2)}</div>
                    <div className="text-xs text-muted-foreground">{tx("Fueling pay-it-forward help in your community")}</div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-primary shrink-0" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
