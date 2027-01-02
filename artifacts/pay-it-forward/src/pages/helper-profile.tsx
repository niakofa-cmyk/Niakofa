import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { useState, useEffect } from "react";
import { useRoute, useLocation } from "wouter";
import { motion } from "framer-motion";
import { ChevronLeft, Star, Heart, MapPin, Shield, CheckCircle2, Clock, MessageCircle, AlertTriangle, Languages, Award } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TrustTierBadge } from "@/components/TrustTierBadge";
import { useAppContext } from "@/lib/AppContext";
import { authHeaders } from "@/lib/auth";
import { ReportModal } from "@/components/ReportModal";
import { AccountKindLine, AccountLabelBadges, type AccountLabelsData } from "@/components/AccountLabels";
import type { User } from "@workspace/api-client-react";

const SPECIALTY_ICONS: Record<string, string> = {
  Groceries: "🛒", Transportation: "🚗", "Tech Help": "💻",
  "Home Repair": "🔧", Medical: "💊", Errands: "📦",
  Emergency: "🚨", Childcare: "👶",
};

export default function HelperProfileScreen() {
  const [, params] = useRoute("/helper/:id");
  const [, setLocation] = useLocation();
  const { currentUser } = useAppContext();
  const helperId = parseInt(params?.id || "0", 10);

  type PublicHelper = User & {
    no_show_count?: number;
    highest_tier_reached?: string;
    helper_languages?: string[] | null;
    helper_bio?: string | null;
    helper_qualifications?: string[] | null;
    specialties?: string[] | null;
    phone_masked?: string | null;
    identity_verified?: boolean;
    background_check_status?: string;
    account_labels?: AccountLabelsData;
  };
  const [helper, setHelper] = useState<PublicHelper | null>(null);
  const [loading, setLoading] = useState(true);
  const [recentHelps, setRecentHelps] = useState<{ title: string; category: string; completed_at: string }[]>([]);

  useEffect(() => {
    if (!helperId) return;
    setLoading(true);
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    fetch(`${base}/api/users/${helperId}/public`, { headers: authHeaders() })
      .then(r => r.json())
      .then((u: PublicHelper) => {
        setHelper(u);
        setLoading(false);
      })
      .catch(() => setLoading(false));

    // Load recent completed requests by this helper (non-critical — section
    // is hidden when empty, so a fetch failure is a silent graceful degradation,
    // not a broken page; we still log so it's visible in devtools if debugging).
    fetch(`${base}/api/requests?helper_id=${helperId}&status=completed&limit=5`, { headers: authHeaders() })
      .then(r => r.json())
      .then((data) => {
        if (Array.isArray(data)) setRecentHelps(data.slice(0, 5));
      })
      .catch((err) => console.warn("[helper-profile] recent helps fetch failed:", err));
  }, [helperId]);

  const [showReport, setShowReport] = useState(false);

  if (loading) {
    return (
      <div className="min-h-[100dvh] bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!helper) {
    return (
      <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center gap-3 px-6">
        <p className="font-bold">Helper not found</p>
        <Button variant="outline" onClick={() => setLocation("/")}>Back</Button>
      </div>
    );
  }

  const specialties: string[] = helper.specialties ?? [];
  const noShowCount = helper.no_show_count ?? 0;
  const completionRate = (helper.help_count ?? 0) > 0
    ? Math.round(((helper.help_count ?? 0) / ((helper.help_count ?? 0) + noShowCount)) * 100)
    : null;
  const tier = helper.trust_score != null && helper.help_count != null
    ? { trust: helper.trust_score, helps: helper.help_count }
    : null;

  return (
    <div className="min-h-[100dvh] bg-background">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3 flex items-center gap-3">
        <Button variant="ghost" size="icon" aria-label="Back" onClick={() => window.history.back()} className="rounded-full shrink-0">
          <ChevronLeft className="w-5 h-5" />
        </Button>
        <span className="font-black text-base truncate">{helper.name}</span>
        {currentUser && currentUser.id !== helperId && (
          <button data-testid="button-report-helper" onClick={() => setShowReport(true)} className="ml-auto min-h-11 text-xs text-muted-foreground active:text-destructive transition-colors px-3 py-1">
            Report
          </button>
        )}
      </div>

      <div className="px-4 pt-6 pb-[calc(2rem+env(safe-area-inset-bottom,0px))] space-y-5 max-w-lg mx-auto">
        {/* Avatar + name */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col items-center text-center gap-3"
        >
          <div className="w-24 h-24 rounded-full overflow-hidden border-4 border-primary/30 shadow-[0_0_30px_rgba(0,212,255,0.15)]">
            {helper.avatar_url ? (
              <img src={helper.avatar_url} alt={helper.name} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full bg-primary/10 flex items-center justify-center text-3xl font-black text-primary">
                {helper.name[0]}
              </div>
            )}
          </div>
          <div>
            <h1 className="text-2xl font-black">{helper.name}</h1>
            {(helper.neighborhood) && (
              <div className="flex items-center justify-center gap-1 text-sm text-muted-foreground mt-1">
                <MapPin className="w-3.5 h-3.5" />
                {[helper.neighborhood].filter(Boolean).join(", ")}
              </div>
            )}
          </div>
          {/* Account labels (spec 2027-01-02): kind as the plain-text
              identity line, then role badges, then earned markers. */}
          <AccountKindLine labels={helper.account_labels} className="text-sm font-bold text-foreground" />
          <AccountLabelBadges labels={helper.account_labels} className="flex flex-wrap justify-center gap-1.5" />
          {tier && (
            <TrustTierBadge trustScore={tier.trust} helpCount={tier.helps} size="md" />
          )}
        </motion.div>

        {isLaunchFeatureEnabled("rewards") && (
          <div className="grid gap-3 grid-cols-2">
            {[
              { label: "Helps", value: helper.help_count ?? 0, color: "text-primary", icon: Heart },
              { label: "Trust", value: `${(helper.trust_score ?? 0).toFixed(0)}%`, color: "text-green-400", icon: Star },
            ].map(({ label, value, color, icon: Icon }) => (
              <div key={label} className="bg-card border border-border rounded-2xl p-3 text-center">
                <Icon className={`w-4 h-4 ${color} mx-auto mb-1`} />
                <div className={`text-xl font-black ${color}`}>{value}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">{label}</div>
              </div>
            ))}
          </div>
        )}

        {isLaunchFeatureEnabled("rewards") && (
          <div className={`rounded-2xl p-4 border ${noShowCount === 0 ? "bg-green-500/5 border-green-500/20" : noShowCount <= 2 ? "bg-yellow-500/5 border-yellow-500/20" : "bg-red-500/5 border-red-500/20"}`}>
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-3 flex items-center gap-1.5">
              <Award className="w-3.5 h-3.5" /> Reliability
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="text-center">
                <div className={`text-2xl font-black ${noShowCount === 0 ? "text-green-400" : noShowCount <= 2 ? "text-yellow-400" : "text-red-400"}`}>
                  {noShowCount}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5 flex items-center justify-center gap-1">
                  {noShowCount > 0 && <AlertTriangle className="w-3 h-3 text-yellow-400 shrink-0" />}
                  No-shows
                </div>
              </div>
              <div className="text-center">
                <div className={`text-2xl font-black ${completionRate === null ? "text-muted-foreground" : completionRate >= 90 ? "text-green-400" : completionRate >= 70 ? "text-yellow-400" : "text-red-400"}`}>
                  {completionRate !== null ? `${completionRate}%` : "—"}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5">Completion rate</div>
              </div>
            </div>
            {noShowCount === 0 && (
              <div className="mt-2 text-xs text-green-500 font-bold text-center">✓ Never abandoned a request</div>
            )}
            {noShowCount > 0 && (
              <p className="mt-2 text-[10px] text-muted-foreground leading-relaxed">
                A no-show is recorded when a helper claims a request then cancels before completing it. Life happens — context matters.
              </p>
            )}
          </div>
        )}

        {/* Languages */}
        {helper.helper_languages && helper.helper_languages.length > 0 && (
          <div className="bg-card border border-border rounded-2xl p-4">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-3 flex items-center gap-1.5">
              <Languages className="w-3.5 h-3.5" /> Languages
            </div>
            <div className="flex flex-wrap gap-2">
              {helper.helper_languages.map(lang => (
                <span key={lang} className="text-xs bg-primary/10 border border-primary/30 text-primary px-3 py-1.5 rounded-full font-bold">
                  {lang}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Bio */}
        {helper.helper_bio && (
          <div className="bg-card border border-border rounded-2xl p-4">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2">About</div>
            <p className="text-sm text-foreground leading-relaxed">{helper.helper_bio}</p>
          </div>
        )}

        {/* Qualifications — self-reported at signup / Helper Settings;
            the server only accepts the known vocabulary, but these are
            member claims, not Niakofa-verified credentials. */}
        {helper.helper_qualifications && helper.helper_qualifications.filter(q => q !== "Background check completed").length > 0 && (
          <div className="bg-card border border-border rounded-2xl p-4">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-3 flex items-center gap-1.5">
              <Award className="w-3.5 h-3.5" /> Qualifications
            </div>
            <div className="flex flex-wrap gap-2">
              {helper.helper_qualifications.filter(q => q !== "Background check completed").map(q => (
                <span key={q} className="text-xs bg-primary/10 border border-primary/30 text-primary px-3 py-1.5 rounded-full font-bold">
                  {q}
                </span>
              ))}
            </div>
            <p className="mt-2 text-[10px] text-muted-foreground leading-relaxed">
              Shared by this helper — ask to see credentials for licensed work.
            </p>
          </div>
        )}

        {/* Verified badges — real signals only. (Previously "Email
            verified"/"Community member" always showed done, "Background
            check" was help_count >= 15, and "Phone verified" read a field
            the public payload never returns.) */}
        <div className="bg-card border border-border rounded-2xl p-4">
          <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-3">Verification</div>
          <div className="flex flex-wrap gap-2">
            {[
              { label: "Identity verified", done: helper.identity_verified === true },
              {
                label: helper.background_check_status === "passed"
                  ? "Background check passed"
                  : helper.background_check_status === "pending"
                    ? "Background check pending"
                    : "Background check",
                done: helper.background_check_status === "passed",
              },
            ].map(({ label, done }) => (
              <div key={label} className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border ${
                done ? "bg-green-500/10 border-green-500/30 text-green-400" : "bg-muted border-border text-muted-foreground"
              }`}>
                {done ? <CheckCircle2 className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                {label}
              </div>
            ))}
          </div>
        </div>

        {/* Specialties */}
        {specialties.length > 0 && (
          <div className="bg-card border border-border rounded-2xl p-4">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-3">Specialties</div>
            <div className="flex flex-wrap gap-2">
              {specialties.map(s => (
                <span key={s} className="flex items-center gap-1.5 text-xs bg-primary/10 border border-primary/30 text-primary px-3 py-1.5 rounded-full font-bold">
                  {SPECIALTY_ICONS[s] ?? "✦"} {s}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Recent activity */}
        {recentHelps.length > 0 && (
          <div className="bg-card border border-border rounded-2xl p-4">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-3">Recent Helps</div>
            <div className="space-y-2.5">
              {recentHelps.map((r, i) => (
                <div key={i} className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-4 h-4 text-primary" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-bold truncate">{r.title}</div>
                    <div className="text-[10px] text-muted-foreground capitalize">{r.category?.replace("_", " ")}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Trust score explanation — only while scores are shown; during
            the no-rewards pilot the Verification card above carries the
            factual status instead of a public score. */}
        {isLaunchFeatureEnabled("rewards") && (
          <div className="bg-muted/30 border border-border rounded-2xl p-4">
            <div className="flex items-start gap-3">
              <Shield className="w-4 h-4 text-primary mt-0.5 shrink-0" />
              <p className="text-xs text-muted-foreground leading-relaxed">
                Trust scores are calculated from community ratings, completion rate, and response time. Scores above 90% qualify for emergency requests.
              </p>
            </div>
          </div>
        )}

        {/* CTA — only show if viewing another user's profile */}
        {currentUser && currentUser.id !== helperId && (
          <Button className="w-full h-12 font-black gap-2" onClick={() => setLocation("/request/new")}>
            <MessageCircle className="w-4 h-4" />
            Request Help from {helper.name.split(" ")[0]}
          </Button>
        )}
      </div>

      {showReport && currentUser && currentUser.id !== helperId && (
        <ReportModal
          reportedUserId={helperId}
          reportedName={helper.name}
          onClose={() => setShowReport(false)}
        />
      )}
    </div>
  );
}
