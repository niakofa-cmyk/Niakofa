import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

/**
 * Government / County Sponsor Application Page
 *
 * Allows a county or government entity representative to apply as a named
 * community pool sponsor. Applications go into admin approval queue.
 * Distinct from individual/business pool sponsorship — this is for
 * government/county entities (county health departments, housing authorities,
 * nonprofits with government affiliation, etc.).
 *
 * Route: /gov-sponsor-apply
 */
import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { ChevronLeft, Landmark, CheckCircle2, Clock, AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/hooks/use-toast";
import { getToken } from "@/lib/auth";
import { useAppContext } from "@/lib/AppContext";

const BASE = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

type SponsorEntityType = "government" | "business" | "faith" | "individual";

const ENTITY_TYPE_LABELS: Record<SponsorEntityType, string> = {
  government: "Government / county",
  business: "Local business",
  faith: "Faith community",
  individual: "Individual patron",
};

interface GovSponsorApp {
  id: number;
  entity_name: string;
  entity_type?: SponsorEntityType;
  county: string;
  state: string;
  approval_status: "pending" | "approved" | "rejected";
  created_at: string;
  anchor_status?: string;
  is_anchor?: boolean;
  settled_verified_amount?: string;
  anchor_threshold_amount?: string;
}

const US_STATES = [
  "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN",
  "IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV",
  "NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN",
  "TX","UT","VT","VA","WA","WV","WI","WY",
];

export default function GovSponsorApplyPage() {
  const [, setLocation] = useLocation();
  const { currentUser } = useAppContext();

  const [myApps, setMyApps] = useState<GovSponsorApp[]>([]);
  const [loadingApps, setLoadingApps] = useState(true);
  // A failed existing-applications check must not render as "no applications"
  // with a fresh form: an approved/pending sponsor could submit a duplicate.
  const [appsLoadFailed, setAppsLoadFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    entity_name: "",
    entity_type: "government" as SponsorEntityType,
    county: "",
    state: "TX",
    city: "",
    contact_name: "",
    contact_email: "",
    contact_phone: "",
    description: "",
    website_url: "",
  });

  const loadApps = useCallback(() => {
    if (!currentUser) return;
    setLoadingApps(true);
    fetch(`${BASE}/api/gov-sponsors/mine`, {
      headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
    })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<GovSponsorApp[]>;
      })
      .then((apps) => { setMyApps(apps); setAppsLoadFailed(false); })
      .catch((err) => {
        setAppsLoadFailed(true);
        reportClientSideEffectFailure("pages.gov-sponsor-apply.load")(err);
      })
      .finally(() => setLoadingApps(false));
  }, [currentUser]);

  useEffect(() => { loadApps(); }, [loadApps]);

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 px-4">
        <Landmark className="w-12 h-12 text-muted-foreground" />
        <p className="text-muted-foreground text-sm">Please sign in to apply as a community sponsor.</p>
        <Button onClick={() => setLocation("/")}>Go Home</Button>
      </div>
    );
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setForm(prev => ({ ...prev, [e.target.name]: e.target.value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.entity_name.trim() || !form.county.trim() || !form.contact_name.trim() || !form.contact_email.trim()) {
      toast({ title: "Missing fields", description: "Please fill in all required fields.", variant: "destructive" });
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`${BASE}/api/gov-sponsors`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
        },
        body: JSON.stringify(form),
      });
      const data = await res.json() as { error?: string; id?: number };
      if (!res.ok) throw new Error(data.error ?? "Submission failed");

      toast({
        title: "Application submitted",
        description: "Our team will review your application and contact you within 3-5 business days.",
      });

      setMyApps(prev => [{ ...data, ...form, approval_status: "pending", created_at: new Date().toISOString() } as GovSponsorApp, ...prev]);
      setForm({ entity_name: "", entity_type: "government", county: "", state: "TX", city: "", contact_name: "", contact_email: "", contact_phone: "", description: "", website_url: "" });
    } catch (err) {
      toast({ title: "Submission failed", description: String(err), variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const statusBadge = (status: string) => {
    if (status === "approved") return <span className="flex items-center gap-1 text-xs text-green-500 font-bold"><CheckCircle2 className="w-3 h-3" /> Approved</span>;
    if (status === "rejected") return <span className="flex items-center gap-1 text-xs text-destructive font-bold"><AlertCircle className="w-3 h-3" /> Not approved</span>;
    return <span className="flex items-center gap-1 text-xs text-yellow-500 font-bold"><Clock className="w-3 h-3" /> Pending review</span>;
  };

  return (
    <div className="min-h-screen bg-background pb-24">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-card/95 backdrop-blur-xl border-b border-border px-4 py-3 flex items-center gap-3">
        <button
          onClick={() => setLocation("/")}
          className="min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-muted transition-colors -ml-1"
          aria-label="Back"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-base font-black uppercase tracking-wider flex items-center gap-2">
            <Landmark className="w-4 h-4 text-primary" />
            Community Sponsor
          </h1>
          <p className="text-[11px] text-muted-foreground">Apply as a pool sponsor — government, business, faith, or individual</p>
        </div>
      </div>

      <div className="max-w-xl mx-auto px-4 pt-6 space-y-6">

        {/* Explainer */}
        <div className="rounded-2xl bg-primary/5 border border-primary/20 p-4 space-y-2">
          <p className="text-sm font-bold text-foreground">What is a Community Sponsor?</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            County health departments, housing authorities, local businesses, faith communities, and
            individual patrons can sponsor the Pay It Forward Fund — Niakofa's community cost fund.
            Sponsors underwrite the documented costs of helping (groceries, gas, supplies) for a
            category or a community, so a neighbor's costs never block the help. Helpers are
            volunteers and are never paid: sponsor money never pays an individual for a job.
            Sponsors are recognized publicly only with their permission, and only after their
            funding has settled.
          </p>
        </div>

        {/* Existing applications */}
        {!loadingApps && myApps.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-black uppercase tracking-wider text-muted-foreground">Your Applications</p>
            {myApps.map(app => (
              <div key={app.id} className="rounded-xl border border-border bg-card p-3 flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-bold">{app.entity_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {ENTITY_TYPE_LABELS[app.entity_type ?? "government"]} · {app.county}, {app.state}
                  </p>
                  {app.approval_status === "approved" && (
                    <p className="text-xs text-muted-foreground">
                      {app.is_anchor
                        ? "Anchor sponsor — settled & verified funding reached the anchor threshold."
                        : `Settled & verified so far: $${app.settled_verified_amount ?? "0.00"} of $${app.anchor_threshold_amount ?? "250.00"} toward anchor status.`}
                    </p>
                  )}
                </div>
                {statusBadge(app.approval_status)}
              </div>
            ))}
          </div>
        )}

        {/* Application form — only once existing applications are known, so a
            failed or pending check can't produce a duplicate application. */}
        {loadingApps ? (
          <div className="flex items-center justify-center py-10 gap-2 text-muted-foreground">
            <RefreshCw className="w-5 h-5 animate-spin" />
            <span className="text-sm">Checking your existing applications…</span>
          </div>
        ) : appsLoadFailed ? (
          <div role="alert" className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-center space-y-3">
            <p className="text-sm font-bold">Couldn&rsquo;t check your existing applications</p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              If you already applied, your application is unchanged — this doesn&rsquo;t
              mean you have none. Please try again before submitting a new one.
            </p>
            <Button variant="outline" className="min-h-11" onClick={loadApps}>
              <RefreshCw className="w-4 h-4 mr-2" /> Try again
            </Button>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-xs font-black uppercase tracking-wider text-muted-foreground">New Application</p>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              Sponsor Type <span className="text-destructive">*</span>
            </label>
            <select
              name="entity_type"
              value={form.entity_type}
              onChange={handleChange}
              className="w-full h-11 px-3 rounded-md border border-input bg-background text-sm"
              required
            >
              {(Object.keys(ENTITY_TYPE_LABELS) as SponsorEntityType[]).map(t => (
                <option key={t} value={t}>{ENTITY_TYPE_LABELS[t]}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              Entity Name <span className="text-destructive">*</span>
            </label>
            <Input
              name="entity_name"
              value={form.entity_name}
              onChange={handleChange}
              placeholder="Tarrant County Health Department"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                County <span className="text-destructive">*</span>
              </label>
              <Input
                name="county"
                value={form.county}
                onChange={handleChange}
                placeholder="Tarrant"
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                State <span className="text-destructive">*</span>
              </label>
              <select
                name="state"
                value={form.state}
                onChange={handleChange}
                className="w-full h-11 px-3 rounded-md border border-input bg-background text-sm"
                required
              >
                {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">City</label>
            <Input
              name="city"
              value={form.city}
              onChange={handleChange}
              placeholder="Fort Worth (optional)"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              Contact Name <span className="text-destructive">*</span>
            </label>
            <Input
              name="contact_name"
              value={form.contact_name}
              onChange={handleChange}
              placeholder="Jane Smith"
              required
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              Contact Email <span className="text-destructive">*</span>
            </label>
            <Input
              name="contact_email"
              type="email"
              value={form.contact_email}
              onChange={handleChange}
              placeholder="jsmith@tarrantcounty.gov"
              required
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Contact Phone</label>
            <Input
              name="contact_phone"
              type="tel"
              value={form.contact_phone}
              onChange={handleChange}
              placeholder="(817) 555-0100"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Website</label>
            <Input
              name="website_url"
              type="url"
              value={form.website_url}
              onChange={handleChange}
              placeholder="https://www.tarrantcounty.gov"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Entity Description</label>
            <textarea
              name="description"
              value={form.description}
              onChange={handleChange}
              rows={3}
              className="w-full px-3 py-2 rounded-md border border-input bg-background text-sm resize-none"
              placeholder="Brief description of your entity and how you'd like to support the community pool..."
            />
          </div>

          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Submitting…" : "Submit Application"}
          </Button>

          <p className="text-[11px] text-muted-foreground text-center leading-relaxed">
            All applications are reviewed by the Niakofa team. Sponsors are recognized publicly
            only with permission, after funding settles. Your contact info is used for coordination only.
          </p>
        </form>
        )}
      </div>
    </div>
  );
}
