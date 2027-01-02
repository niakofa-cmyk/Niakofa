import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

/**
 * Civic Portal — County / Government Sponsor Request Board
 *
 * Allows an approved government/county sponsor to post community needs that
 * are dispatched to nearby helpers via the standard claim/complete pipeline.
 *
 * Gate logic:
 *   - Not logged in → prompt to sign in
 *   - No gov-sponsor application → prompt to apply
 *   - Application pending/rejected → show status
 *   - Application approved → show request form + list of existing civic requests
 *
 * Route: /civic-portal
 */
import { useState, useEffect, useCallback, useRef } from "react";
import { useLocation } from "wouter";
import {
  Landmark, ChevronLeft, Plus, Clock, CheckCircle2,
  AlertCircle, MapPin, ClipboardList, Send, RefreshCw,
  Layers, BarChart2, ExternalLink, Trash2, ChevronDown,
  Banknote, ShieldCheck, FilePlus2, CircleDollarSign,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StripePaymentModal, isStripeConfigured } from "@/components/StripePaymentModal";
import { toast } from "@/hooks/use-toast";
import { getToken } from "@/lib/auth";
import { HELP_CATEGORIES, HELP_CATEGORY_LABELS, type HelpCategory } from "@workspace/trust-tiers";
import { useAppContext } from "@/lib/AppContext";
import { usePersistedState } from "@/hooks/usePersistedState";

const BASE = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } : { "Content-Type": "application/json" };
}

interface GovSponsorApp {
  id: number;
  entity_name: string;
  county: string;
  state: string;
  city: string | null;
  entity_type?: string;
  approval_status: "pending" | "approved" | "rejected";
  created_at: string;
}

interface CivicRequest {
  id: number;
  title: string;
  description: string | null;
  category: string;
  urgency: string;
  status: string;
  neighborhood: string | null;
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
}

interface Budget {
  id: number;
  name: string;
  fiscal_year: string;
  appropriation_reference: string | null;
  category: string | null;
  authorized_amount: string;
  status: "active" | "closed";
  created_at: string;
  committed_amount: string;
  available_amount: string;
  gross_received_amount: string;
  stripe_fee_amount: string;
  net_received_amount: string;
  usable_received_amount: string;
  remaining_authorization_amount: string;
}

interface Allocation {
  id: number;
  budget_id: number;
  budget_name: string;
  budget_category?: string | null;
  fiscal_year: string;
  request_id: number;
  request_title: string;
  request_category: string;
  request_urgency: string;
  request_status: string;
  amount: string;
  status: "approved";
  notes: string | null;
  created_at: string;
  transfer_amount: string;
  transfer_status: "transferred" | "not_transferred";
  bank_paid_amount: string;
  bank_payouts: {
    reference: string;
    status: string;
    matched_amount: string;
    arrival_date: string | null;
  }[];
}

interface FundingReceipt {
  id: number;
  budget_id: number;
  budget_name: string;
  gross_amount: string;
  refunded_amount: string;
  stripe_fee_amount: string;
  net_amount: string;
  net_refunded_amount: string;
  net_after_refunds: string | null;
  net_disputed_amount: string;
  net_after_disputes: string | null;
  refund_net_verified: boolean;
  status: string;
  settlement_status: string;
  stripe_payment_intent_id: string | null;
  created_at: string;
}

interface FundingReport {
  summary: {
    authorized_amount: string;
    committed_amount: string;
    available_amount: string;
    completed_service_value: string;
    gross_received_amount: string;
    stripe_fee_amount: string;
    net_received_amount: string;
    usable_received_amount: string;
    transfer_amount: string;
    bank_paid_amount: string;
    anchor_status?: string;
    is_anchor?: boolean;
    settled_verified_amount?: string;
    anchor_threshold_amount?: string;
    category_totals?: { category: string; committed_amount: string }[];
  };
  receipts: FundingReceipt[];
  allocations: Allocation[];
}

interface FundingPaymentIntent {
  receiptId: number;
  budgetId: number;
  amount: number;
  clientSecret: string;
}

interface OpenFundingRequest {
  id: number;
  title: string;
  description: string | null;
  category: string;
  urgency: string;
  payment_type: string;
  neighborhood: string | null;
  estimated_hours: number | null;
  created_at: string;
  lat: number | null;
  lng: number | null;
}

const CATEGORIES = [
  "Food & Groceries", "Transportation", "Home Repair", "Medical",
  "Childcare", "Tech Help", "Errands", "Emergency", "Other",
];

const URGENCY_OPTS = [
  { value: "low", label: "Low — within a week" },
  { value: "medium", label: "Medium — within a few days" },
  { value: "high", label: "High — today" },
  { value: "emergency", label: "Emergency — right now" },
];

const STATUS_COLOR: Record<string, string> = {
  open: "text-emerald-400",
  claimed: "text-blue-400",
  completed: "text-muted-foreground",
  cancelled: "text-red-400",
};

function statusLabel(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatMoney(value: string | number | null | undefined) {
  const amount = Number(value ?? 0);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
}

const BLANK_FORM = {
  title: "",
  description: "",
  category: "Other",
  urgency: "medium",
  neighborhood: "",
  estimated_hours: "",
};

export default function CivicPortalPage() {
  const [, setLocation] = useLocation();
  const { currentUser } = useAppContext();

  const [sponsor, setSponsor] = useState<GovSponsorApp | null>(null);
  const [loadingSponsor, setLoadingSponsor] = useState(true);
  // A failed sponsor check must not render as "no application": an approved
  // sponsor would be told to apply again. Same for the request list below —
  // a failed load is not "No community needs posted yet."
  const [sponsorLoadFailed, setSponsorLoadFailed] = useState(false);
  const [requestsLoadFailed, setRequestsLoadFailed] = useState(false);
  // Data-loss fix: was plain useState([]) — unmounting this screen (nav
  // away) and coming back, or a hard refresh, always restarted from an
  // empty list and flashed "no requests" before the re-fetch resolved.
  // usePersistedState mirrors this list to sessionStorage so the
  // last-known-good data paints immediately; the existing "never clear on
  // fetch error" handling in loadRequests below is unchanged.
  const [requests, setRequests] = usePersistedState<CivicRequest[]>("niakofa_civic_portal_requests", []);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkForms, setBulkForms] = useState([{ ...BLANK_FORM }, { ...BLANK_FORM }]);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsNote, setSettingsNote] = useState("");
  const [settingsSubmitting, setSettingsSubmitting] = useState(false);

  // County Kindness Index — public metrics from /api/impact/:county
  const [kindnessIndex, setKindnessIndex] = useState<{
    completed: number; active_helpers: number; pool_health: number; completions_30d: number;
  } | null>(null);

  const [form, setForm] = useState({ ...BLANK_FORM });
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [report, setReport] = useState<FundingReport | null>(null);
  const [fundingRequests, setFundingRequests] = useState<OpenFundingRequest[]>([]);
  const [fundingLoading, setFundingLoading] = useState(true);
  const [fundingError, setFundingError] = useState("");
  const [budgetFormOpen, setBudgetFormOpen] = useState(false);
  const [budgetSubmitting, setBudgetSubmitting] = useState(false);
  const [budgetForm, setBudgetForm] = useState({
    name: "", fiscal_year: "", appropriation_reference: "", category: "", authorized_amount: "",
  });
  const [allocationForm, setAllocationForm] = useState({
    budget_id: "", request_id: "", amount: "", notes: "",
  });
  const [allocationSubmitting, setAllocationSubmitting] = useState(false);
  const [fundingPaymentAmounts, setFundingPaymentAmounts] = useState<Record<number, string>>({});
  const [fundingPaymentAttemptKeys, setFundingPaymentAttemptKeys] = useState<Record<number, string>>({});
  const [fundingPaymentSubmitting, setFundingPaymentSubmitting] = useState<number | null>(null);
  const [fundingPaymentIntent, setFundingPaymentIntent] = useState<FundingPaymentIntent | null>(null);

  // Load the user's approved gov-sponsor record
  const loadSponsor = useCallback(() => {
    if (!currentUser) { setLoadingSponsor(false); return; }
    setLoadingSponsor(true);
    fetch(`${BASE}/api/gov-sponsors/mine`, { headers: authHeaders() })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<GovSponsorApp[]>;
      })
      .then((apps: GovSponsorApp[]) => {
        const approved = apps.find(a => a.approval_status === "approved");
        setSponsor(approved ?? (apps[0] ?? null));
        setSponsorLoadFailed(false);
      })
      .catch((err) => {
        setSponsorLoadFailed(true);
        reportClientSideEffectFailure("pages.civic-portal.sponsor")(err);
      })
      .finally(() => setLoadingSponsor(false));
  }, [currentUser]);

  useEffect(() => { loadSponsor(); }, [loadSponsor]);

  // Load civic requests for this sponsor.
  // hasLoadedRef: only show the loading skeleton on the very first fetch so
  // that a background refresh (after posting a new request) never flashes
  // empty while the new list arrives.
  const requestsLoadedRef = useRef(false);
  const loadRequests = useCallback(() => {
    if (!sponsor || sponsor.approval_status !== "approved") return;
    if (!requestsLoadedRef.current) setLoadingRequests(true);
    fetch(`${BASE}/api/civic/portal/requests`, { headers: authHeaders() })
      .then(r => r.ok ? r.json() as Promise<CivicRequest[]> : Promise.reject(r.status))
      .then(data => { setRequests(data); requestsLoadedRef.current = true; setRequestsLoadFailed(false); })
      .catch((err) => {
        setRequestsLoadFailed(true);
        reportClientSideEffectFailure("pages.civic-portal.requests")(err);
      })
      .finally(() => setLoadingRequests(false));
  }, [sponsor, setRequests]);

  useEffect(() => { loadRequests(); }, [loadRequests]);

  const loadFunding = useCallback(async () => {
    if (!sponsor || sponsor.approval_status !== "approved") return;
    setFundingLoading(true);
    setFundingError("");
    try {
      // Stripe balance transactions can become available after the initial
      // success webhook. Refresh that authoritative state before calculating
      // cash-backed commitments; a refresh failure never fabricates a receipt.
      await fetch(`${BASE}/api/civic/funding/receipts/refresh`, {
        method: "POST",
        headers: authHeaders(),
      }).catch(() => undefined);
      const [budgetRes, reportRes, requestsRes] = await Promise.all([
        fetch(`${BASE}/api/civic/funding/budgets`, { headers: authHeaders() }),
        fetch(`${BASE}/api/civic/funding/report`, { headers: authHeaders() }),
        fetch(`${BASE}/api/civic/portal/open-requests`, { headers: authHeaders() }),
      ]);
      if (!budgetRes.ok || !reportRes.ok || !requestsRes.ok) {
        throw new Error("Funding data could not be loaded. Please try again.");
      }
      const [budgetData, reportData, requestData] = await Promise.all([
        budgetRes.json() as Promise<Budget[]>,
        reportRes.json() as Promise<FundingReport>,
        requestsRes.json() as Promise<{ requests: OpenFundingRequest[] }>,
      ]);
      setBudgets(budgetData);
      setReport(reportData);
      setFundingRequests(requestData.requests ?? []);
      setAllocationForm(current => ({
        ...current,
        budget_id: current.budget_id || String(budgetData.find(b => b.status === "active")?.id ?? ""),
        request_id: current.request_id || String(requestData.requests?.[0]?.id ?? ""),
      }));
    } catch (error) {
      setFundingError(error instanceof Error ? error.message : "Funding data could not be loaded.");
    } finally {
      setFundingLoading(false);
    }
  }, [sponsor]);

  useEffect(() => { void loadFunding(); }, [loadFunding]);

  const submitBudget = async (event: React.FormEvent) => {
    event.preventDefault();
    const amount = Number(budgetForm.authorized_amount);
    // Appropriation references are government-only; other sponsor types
    // identify a budget by its name (the campaign/purpose name).
    const referenceRequired = !sponsor?.entity_type || sponsor.entity_type === "government";
    if (!budgetForm.name.trim() || !budgetForm.fiscal_year.trim() ||
      (referenceRequired && !budgetForm.appropriation_reference.trim()) || !Number.isFinite(amount) || amount <= 0) {
      toast({ title: "Complete all budget authorization fields", variant: "destructive" });
      return;
    }
    setBudgetSubmitting(true);
    try {
      const response = await fetch(`${BASE}/api/civic/funding/budgets`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          name: budgetForm.name.trim(),
          fiscal_year: budgetForm.fiscal_year.trim(),
          appropriation_reference: budgetForm.appropriation_reference.trim(),
          ...(budgetForm.category ? { category: budgetForm.category } : {}),
          authorized_amount: amount,
        }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(err.error ?? "Could not create budget authorization.");
      }
      setBudgetForm({ name: "", fiscal_year: "", appropriation_reference: "", category: "", authorized_amount: "" });
      setBudgetFormOpen(false);
      toast({ title: "Budget authorization recorded" });
      await loadFunding();
    } catch (error) {
      toast({ title: "Authorization not recorded", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setBudgetSubmitting(false);
    }
  };

  const closeBudget = async (budget: Budget) => {
    if (!window.confirm(`Close “${budget.name}”? Existing commitments remain recorded.`)) return;
    try {
      const response = await fetch(`${BASE}/api/civic/funding/budgets/${budget.id}/close`, {
        method: "PATCH",
        headers: authHeaders(),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(err.error ?? "Could not close budget.");
      }
      toast({ title: "Budget closed", description: `${budget.name} is no longer available for new commitments.` });
      await loadFunding();
    } catch (error) {
      toast({ title: "Budget not closed", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  const startBudgetPayment = async (event: React.FormEvent, budget: Budget) => {
    event.preventDefault();
    const amount = Number(fundingPaymentAmounts[budget.id] ?? "");
    if (!isStripeConfigured()) {
      toast({ title: "Stripe payments are unavailable", description: "This environment does not have a matching Stripe payment key.", variant: "destructive" });
      return;
    }
    if (
      budget.status !== "active" ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > Number(budget.remaining_authorization_amount)
    ) {
      toast({ title: "Enter an amount within the remaining authorization", variant: "destructive" });
      return;
    }
    setFundingPaymentSubmitting(budget.id);
    const storageKey = `niakofa_civic_funding_attempt_${budget.id}`;
    let operationKey: string;
    try {
      operationKey = sessionStorage.getItem(storageKey) ?? fundingPaymentAttemptKeys[budget.id] ?? crypto.randomUUID();
      sessionStorage.setItem(storageKey, operationKey);
    } catch {
      operationKey = fundingPaymentAttemptKeys[budget.id] ?? crypto.randomUUID();
    }
    setFundingPaymentAttemptKeys(current => ({ ...current, [budget.id]: operationKey }));
    try {
      const response = await fetch(`${BASE}/api/civic/funding/budgets/${budget.id}/payment-intent`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json", "Idempotency-Key": operationKey },
        body: JSON.stringify({ amount }),
      });
      const data = await response.json().catch(() => ({})) as {
        receipt_id?: number;
        status?: string;
        client_secret?: string | null;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error ?? "Could not start the Stripe payment.");
      setFundingPaymentAmounts((current) => ({ ...current, [budget.id]: "" }));
      if (!data.receipt_id || !data.client_secret) {
        try { sessionStorage.removeItem(storageKey); } catch { /* storage is optional */ }
        setFundingPaymentAttemptKeys(current => {
          const { [budget.id]: _removed, ...rest } = current;
          return rest;
        });
        toast({
          title: "Payment is awaiting Stripe confirmation",
          description: "A budget receipt appears only after the signed Stripe event is processed.",
        });
        await loadFunding();
        return;
      }
      setFundingPaymentIntent({
        receiptId: data.receipt_id,
        budgetId: budget.id,
        amount,
        clientSecret: data.client_secret,
      });
    } catch (error) {
      toast({
        title: "Payment could not be started",
        description: error instanceof Error ? error.message : "Retry this attempt; it uses the same idempotency key.",
        variant: "destructive",
      });
    } finally {
      setFundingPaymentSubmitting(null);
    }
  };

  const finishBudgetPayment = async (cancel: boolean) => {
    if (!fundingPaymentIntent) return;
    const intent = fundingPaymentIntent;
    const storageKey = `niakofa_civic_funding_attempt_${intent.budgetId}`;
    setFundingPaymentIntent(null);
    setFundingPaymentAttemptKeys(current => {
      const { [intent.budgetId]: _removed, ...rest } = current;
      return rest;
    });
    if (cancel) {
      try {
        const response = await fetch(`${BASE}/api/civic/funding/receipts/${intent.receiptId}/cancel`, {
          method: "POST",
          headers: authHeaders(),
        });
        if (response.ok) {
          try { sessionStorage.removeItem(storageKey); } catch { /* storage is optional */ }
        } else {
          const data = await response.json().catch(() => ({})) as { error?: string };
          toast({
            title: "Payment may still be processing",
            description: data.error ?? "The receipt will remain pending until Stripe confirms its state.",
          });
        }
      } catch {
        toast({ title: "Payment status could not be checked", description: "The receipt remains reserved until Stripe confirms its state." });
      }
    } else {
      try { sessionStorage.removeItem(storageKey); } catch { /* storage is optional */ }
      toast({
        title: "Payment submitted",
        description: "The receipt will be confirmed after Stripe's signed event is processed.",
      });
    }
    await loadFunding();
  };

  const submitAllocation = async (event: React.FormEvent) => {
    event.preventDefault();
    const amount = Number(allocationForm.amount);
    const budgetId = Number(allocationForm.budget_id);
    const requestId = Number(allocationForm.request_id);
    const budget = budgets.find(item => item.id === budgetId);
    if (!budget || budget.status !== "active" || !requestId || !Number.isFinite(amount) || amount <= 0) {
      toast({ title: "Select an active budget and open request, then enter a valid amount", variant: "destructive" });
      return;
    }
    if (amount > Number(budget.available_amount)) {
      toast({ title: "Amount exceeds available budget authorization", variant: "destructive" });
      return;
    }
    setAllocationSubmitting(true);
    try {
      const response = await fetch(`${BASE}/api/civic/funding/allocations`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          budget_id: budgetId,
          request_id: requestId,
          amount,
          ...(allocationForm.notes.trim() ? { notes: allocationForm.notes.trim() } : {}),
        }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(err.error ?? "Could not record commitment.");
      }
      setAllocationForm(current => ({ ...current, amount: "", notes: "" }));
      toast({ title: "Commitment recorded", description: "This reserves confirmed receipts toward the request's documented costs of helping. Helpers are volunteers — sponsor money never pays a helper." });
      await loadFunding();
    } catch (error) {
      toast({ title: "Commitment not recorded", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setAllocationSubmitting(false);
    }
  };

  // Load County Kindness Index from public impact endpoint
  useEffect(() => {
    if (!sponsor || sponsor.approval_status !== "approved") return;
    const county = sponsor.county.toLowerCase().replace(/\s+/g, "-");
    fetch(`${BASE}/api/impact/${encodeURIComponent(county)}`)
      .then(r => r.ok ? r.json() : null)
      .then((d: { requests?: { completed?: number }; helpers?: { active_now?: number }; pool?: { health_pct?: number }; activity?: { completions_30d?: number } } | null) => {
        if (!d) return;
        setKindnessIndex({
          completed: d.requests?.completed ?? 0,
          active_helpers: d.helpers?.active_now ?? 0,
          pool_health: d.pool?.health_pct ?? 0,
          completions_30d: d.activity?.completions_30d ?? 0,
        });
      })
      .catch(reportClientSideEffectFailure("pages.civic-portal.save"));
  }, [sponsor]);

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>
  ) => setForm(f => ({ ...f, [e.target.name]: e.target.value }));

  const postSingleRequest = async (body: Record<string, unknown>) => {
    const res = await fetch(`${BASE}/api/civic/portal/requests`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(err.error ?? "Failed to post request");
    }
    return res.json();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) { toast({ title: "Title is required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        title: form.title.trim(),
        description: form.description.trim() || null,
        category: form.category,
        urgency: form.urgency,
        neighborhood: form.neighborhood.trim() || null,
      };
      if (form.estimated_hours) {
        const h = parseFloat(form.estimated_hours);
        if (!isNaN(h) && h > 0) body.estimated_hours = h;
      }
      await postSingleRequest(body);
      toast({ title: "Community need posted", description: "Nearby helpers will be notified." });
      setForm({ ...BLANK_FORM });
      setShowForm(false);
      loadRequests();
    } catch (err) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Could not post request.", variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = bulkForms.filter(f => f.title.trim());
    if (valid.length === 0) {
      toast({ title: "Add at least one request title", variant: "destructive" });
      return;
    }
    setBulkSubmitting(true);
    let succeeded = 0;
    let failed = 0;
    for (const f of valid) {
      try {
        const body: Record<string, unknown> = {
          title: f.title.trim(),
          description: f.description.trim() || null,
          category: f.category,
          urgency: f.urgency,
          neighborhood: f.neighborhood.trim() || null,
        };
        if (f.estimated_hours) {
          const h = parseFloat(f.estimated_hours);
          if (!isNaN(h) && h > 0) body.estimated_hours = h;
        }
        await postSingleRequest(body);
        succeeded++;
      } catch {
        failed++;
      }
    }
    toast({
      title: `${succeeded} request${succeeded !== 1 ? "s" : ""} posted${failed > 0 ? `, ${failed} failed` : ""}`,
      description: "Nearby helpers have been notified.",
      variant: failed > 0 ? "destructive" : "default",
    });
    setBulkForms([{ ...BLANK_FORM }, { ...BLANK_FORM }]);
    setBulkMode(false);
    loadRequests();
    setBulkSubmitting(false);
  };

  // ── Not signed in ──────────────────────────────────────────────────────────
  if (!currentUser) {
    return (
      <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center gap-4 px-4">
        <Landmark className="w-12 h-12 text-muted-foreground" />
        <p className="text-sm text-muted-foreground text-center">
          Sign in to access the Civic Partner Portal.
        </p>
        <Button data-testid="button-civic-sign-in" onClick={() => setLocation("/login")}>Sign In</Button>
      </div>
    );
  }

  // ── Loading ────────────────────────────────────────────────────────────────
  if (loadingSponsor) {
    return (
      <div className="min-h-[100dvh] bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // ── Sponsor check failed ───────────────────────────────────────────────────
  if (sponsorLoadFailed && !sponsor) {
    return (
      <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center gap-4 px-6 text-center">
        <AlertCircle className="w-14 h-14 text-destructive" />
        <div>
          <h2 className="text-xl font-bold mb-2">Couldn&rsquo;t load your sponsor account</h2>
          <p className="text-sm text-muted-foreground leading-relaxed max-w-xs">
            We couldn&rsquo;t check your sponsor status. If you&rsquo;re already
            approved, this doesn&rsquo;t mean that changed — please try again before
            submitting a new application.
          </p>
        </div>
        <Button className="min-h-11" onClick={loadSponsor}>Try again</Button>
        <button
          className="min-h-11 px-3 text-xs text-muted-foreground underline underline-offset-2"
          onClick={() => setLocation("/")}
        >
          Back to map
        </button>
      </div>
    );
  }

  // ── No application ─────────────────────────────────────────────────────────
  if (!sponsor) {
    return (
      <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center gap-6 px-6 text-center">
        <Landmark className="w-14 h-14 text-primary" />
        <div>
          <h2 className="text-xl font-bold mb-2">Civic Partner Portal</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Counties, businesses, faith communities, and neighbors can post community
            needs for nearby Niakofa helpers and underwrite the documented costs of helping.
          </p>
        </div>
        <Button onClick={() => setLocation("/gov-sponsor/apply")}>
          Apply as a Sponsor
        </Button>
        <button
          className="min-h-11 px-3 text-xs text-muted-foreground underline underline-offset-2"
          onClick={() => setLocation("/")}
        >
          Back to map
        </button>
      </div>
    );
  }

  // ── Application pending / rejected ─────────────────────────────────────────
  if (sponsor.approval_status !== "approved") {
    return (
      <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center gap-4 px-6 text-center">
        <button
          className="absolute top-4 left-4 p-2 rounded-full hover:bg-white/10"
          onClick={() => setLocation("/")}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        {sponsor.approval_status === "pending" ? (
          <>
            <Clock className="w-14 h-14 text-yellow-400" />
            <h2 className="text-xl font-bold">Application Under Review</h2>
            <p className="text-sm text-muted-foreground max-w-xs">
              Your application for <strong>{sponsor.entity_name}</strong> is being reviewed.
              You'll be notified once approved.
            </p>
          </>
        ) : (
          <>
            <AlertCircle className="w-14 h-14 text-red-400" />
            <h2 className="text-xl font-bold">Application Not Approved</h2>
            <p className="text-sm text-muted-foreground max-w-xs">
              Your application for <strong>{sponsor.entity_name}</strong> was not approved.
              Contact the Niakofa team for more information.
            </p>
            <Button variant="outline" onClick={() => setLocation("/gov-sponsor/apply")}>
              Submit a New Application
            </Button>
          </>
        )}
      </div>
    );
  }

  // ── Approved sponsor — main portal ─────────────────────────────────────────
  // A category-restricted budget (item 11e) can only fund requests in its
  // category, so the commitment form offers just those requests once such a
  // budget is selected. The API enforces the same rule server-side.
  const allocationBudget = budgets.find(item => item.id === Number(allocationForm.budget_id));
  const allocationRequests = allocationBudget?.category
    ? fundingRequests.filter(request => request.category === allocationBudget.category)
    : fundingRequests;
  return (
    <div className="min-h-[100dvh] bg-background pb-24">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-sm border-b border-border px-4 py-3 flex items-center gap-3">
        <button
          className="p-2 rounded-full hover:bg-white/10"
          onClick={() => setLocation("/")}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="font-bold text-base leading-tight truncate">Civic Portal</h1>
          <p className="text-xs text-muted-foreground truncate">{sponsor.entity_name}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => { setBulkMode(v => !v); setShowForm(false); }}
          >
            <Layers className="w-3.5 h-3.5 mr-1" />
            Bulk
          </Button>
          <Button size="sm" onClick={() => { setShowForm(v => !v); setBulkMode(false); }}>
            <Plus className="w-4 h-4 mr-1" />
            New Need
          </Button>
        </div>
      </div>

      <div className="px-4 pt-4 space-y-4">
        {/* Sponsor badge */}
        <div className="flex items-center gap-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-4 py-3">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-emerald-300">Verified Civic Partner</p>
            <p className="text-xs text-muted-foreground truncate">
              {sponsor.county} County{sponsor.city ? `, ${sponsor.city}` : ""}, {sponsor.state}
            </p>
          </div>
          <a
            href={`/impact/${sponsor.county.toLowerCase().replace(/\s+/g, "-")}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300 shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Public View
          </a>
        </div>

        {/* Municipal funding authorization and request-reservation workspace */}
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-card shadow-sm" aria-labelledby="funding-workspace-title">
          <div className="bg-[#10263c] px-4 py-5 text-white sm:px-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-cyan-200">
                  <ShieldCheck className="h-4 w-4" /> Municipal partnership
                </div>
                <h2 id="funding-workspace-title" className="text-2xl font-semibold tracking-tight">Cost underwriting — budget authorizations &amp; commitments</h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-300">
                  Record budget authorizations and reserve amounts toward the documented costs of eligible requests in your city or county. Sponsors underwrite costs by category or community — never payment to an individual for a job; helpers are volunteers.
                </p>
              </div>
              <Button
                data-testid="button-new-budget-authorization"
                variant="outline"
                className="shrink-0 border-cyan-200/40 bg-white/5 text-white hover:bg-white/10 hover:text-white"
                onClick={() => setBudgetFormOpen(value => !value)}
              >
                <FilePlus2 className="mr-2 h-4 w-4" />
                {budgetFormOpen ? "Close form" : "New authorization"}
              </Button>
            </div>
          </div>

          <div className="space-y-5 p-4 sm:p-6">
            <div className="flex items-start gap-3 rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-3 text-amber-950">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <p data-testid="notice-funding-disclaimer" className="text-xs leading-relaxed">
                Authorized and committed amounts are not evidence of cash receipt or disbursement. A completed request means service was completed; it is not proof it was paid.
              </p>
            </div>

            {budgetFormOpen && (
              <form onSubmit={submitBudget} className="rounded-xl border border-cyan-200 bg-cyan-50/50 p-4 sm:p-5">
                <div className="mb-4">
                  <h3 className="text-sm font-bold">Record a budget authorization</h3>
                  <p className="mt-1 text-xs text-muted-foreground">{(!sponsor.entity_type || sponsor.entity_type === "government") ? "Enter the official appropriation reference. This creates an authorization record, not a payment." : "Name the campaign or purpose this budget funds. This creates an authorization record, not a payment."}</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1.5 text-xs font-semibold">
                    Budget name
                    <Input data-testid="input-budget-name" value={budgetForm.name} onChange={e => setBudgetForm(v => ({ ...v, name: e.target.value }))} maxLength={120} required placeholder="e.g. Resident essentials" />
                  </label>
                  <label className="space-y-1.5 text-xs font-semibold">
                    Fiscal year
                    <Input data-testid="input-budget-fiscal-year" value={budgetForm.fiscal_year} onChange={e => setBudgetForm(v => ({ ...v, fiscal_year: e.target.value }))} maxLength={20} required placeholder="e.g. FY 2026" />
                  </label>
                  <label className="space-y-1.5 text-xs font-semibold">
                    {(!sponsor.entity_type || sponsor.entity_type === "government") ? "Appropriation reference" : "Reference (optional)"}
                    <Input data-testid="input-budget-appropriation-reference" value={budgetForm.appropriation_reference} onChange={e => setBudgetForm(v => ({ ...v, appropriation_reference: e.target.value }))} maxLength={100} required={!sponsor.entity_type || sponsor.entity_type === "government"} placeholder={(!sponsor.entity_type || sponsor.entity_type === "government") ? "Resolution, line item, or ordinance" : "Grant, campaign, or donor note"} />
                  </label>
                  <label className="space-y-1.5 text-xs font-semibold">
                    Fund only this category <span className="font-normal text-muted-foreground">optional</span>
                    <select data-testid="select-budget-category" value={budgetForm.category} onChange={e => setBudgetForm(v => ({ ...v, category: e.target.value }))} className="w-full rounded-md border border-input bg-background px-3 py-2.5 text-sm font-normal">
                      <option value="">Any category</option>
                      {HELP_CATEGORIES.map(value => <option key={value} value={value}>{HELP_CATEGORY_LABELS[value]}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1.5 text-xs font-semibold">
                    Authorized amount (USD)
                    <Input data-testid="input-budget-authorized-amount" type="number" min="0.01" step="0.01" value={budgetForm.authorized_amount} onChange={e => setBudgetForm(v => ({ ...v, authorized_amount: e.target.value }))} required placeholder="0.00" />
                  </label>
                </div>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <Button data-testid="button-cancel-budget-authorization" type="button" variant="outline" onClick={() => setBudgetFormOpen(false)}>Cancel</Button>
                  <Button data-testid="button-submit-budget-authorization" type="submit" disabled={budgetSubmitting}>
                    {budgetSubmitting ? "Saving authorization…" : "Record authorization"}
                  </Button>
                </div>
              </form>
            )}

            {fundingLoading && !report ? (
              <div data-testid="state-funding-loading" className="space-y-3" aria-label="Loading funding records">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[1, 2, 3, 4].map(item => <div key={item} className="h-20 animate-pulse rounded-xl bg-muted" />)}</div>
                <div className="h-28 animate-pulse rounded-xl bg-muted" />
              </div>
            ) : fundingError ? (
              <div data-testid="state-funding-error" role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-semibold">Funding records unavailable</p>
                  <p className="mt-1 text-xs text-muted-foreground">{fundingError}</p>
                </div>
                <Button data-testid="button-retry-funding" size="sm" variant="outline" onClick={() => void loadFunding()}>
                  <RefreshCw className="mr-2 h-3.5 w-3.5" /> Retry
                </Button>
              </div>
            ) : (
              <>
                {report && (
                  <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                    {[
                      { label: "Budget authorization", value: report.summary.authorized_amount, tone: "text-slate-900" },
                      { label: "Net received", value: report.summary.net_received_amount, tone: "text-blue-900" },
                      { label: "Stripe fees", value: report.summary.stripe_fee_amount, tone: "text-slate-700" },
                      { label: "Committed amount", value: report.summary.committed_amount, tone: "text-amber-800" },
                      { label: "Available to commit", value: report.summary.available_amount, tone: "text-emerald-800" },
                      { label: "Legacy helper transfers", value: report.summary.transfer_amount, tone: "text-cyan-900" },
                      { label: "Legacy bank payouts confirmed", value: report.summary.bank_paid_amount, tone: "text-violet-900" },
                      { label: "Completed helps — costs committed", value: report.summary.completed_service_value, tone: "text-cyan-900" },
                      { label: report.summary.is_anchor ? "Anchor sponsor — settled & verified" : `Settled toward anchor (${formatMoney(report.summary.anchor_threshold_amount ?? "250.00")})`, value: report.summary.settled_verified_amount ?? "0.00", tone: "text-emerald-900" },
                    ].map(metric => (
                      <div key={metric.label} className="rounded-xl border border-border bg-background p-3.5">
                        <p className="text-[10px] font-bold uppercase leading-snug tracking-wider text-muted-foreground">{metric.label}</p>
                        <p data-testid={`metric-${metric.label.toLowerCase().replaceAll(" ", "-")}`} className={`mt-2 font-mono text-lg font-bold tracking-tight ${metric.tone}`}>
                          {formatMoney(metric.value)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
                {report && (report.summary.category_totals?.length ?? 0) > 0 && (
                  <div data-testid="category-totals" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-semibold text-foreground">Committed by category:</span>
                    {report.summary.category_totals!.map(total => (
                      <span key={total.category} className="rounded-full border border-border bg-background px-2.5 py-1">
                        {HELP_CATEGORY_LABELS[total.category as HelpCategory] ?? total.category} · {formatMoney(total.committed_amount)}
                      </span>
                    ))}
                  </div>
                )}

                <div className="grid gap-5 xl:grid-cols-[1.05fr_0.95fr]">
                  <div className="space-y-3">
                    <div className="flex items-end justify-between gap-3">
                      <div>
                        <h3 className="flex items-center gap-2 text-sm font-bold"><Banknote className="h-4 w-4 text-primary" /> Budget authorizations</h3>
                        <p className="mt-1 text-xs text-muted-foreground">Only Stripe-confirmed, available net receipts can back new commitments.</p>
                      </div>
                      <Button data-testid="button-refresh-funding" size="sm" variant="ghost" onClick={() => void loadFunding()} aria-label="Refresh budget and commitment records">
                        <RefreshCw className={`h-4 w-4 ${fundingLoading ? "animate-spin" : ""}`} />
                      </Button>
                    </div>
                    {budgets.length === 0 ? (
                      <div data-testid="state-budgets-empty" className="rounded-xl border border-dashed border-border bg-muted/25 px-4 py-6 text-center">
                        <Banknote className="mx-auto h-7 w-7 text-muted-foreground/60" />
                        <p className="mt-2 text-sm font-semibold">No budget authorizations yet</p>
                        <p className="mt-1 text-xs text-muted-foreground">Record an authorization to begin.</p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {budgets.map(budget => (
                          <article data-testid={`card-budget-${budget.id}`} key={budget.id} className="rounded-xl border border-border bg-background p-3.5">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <h4 className="text-sm font-bold">{budget.name}</h4>
                                  <span data-testid={`status-budget-${budget.id}`} className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${budget.status === "active" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>{budget.status}</span>
                                  <span className="text-xs text-muted-foreground">{budget.fiscal_year}</span>
                                </div>
                                {budget.appropriation_reference && (
                                  <p data-testid={`text-appropriation-${budget.id}`} className="mt-1 break-words text-[11px] text-muted-foreground">Reference: {budget.appropriation_reference}</p>
                                )}
                                {budget.category && (
                                  <p data-testid={`text-budget-category-${budget.id}`} className="mt-1 break-words text-[11px] text-muted-foreground">Underwrites only: {HELP_CATEGORY_LABELS[budget.category as HelpCategory] ?? budget.category} costs</p>
                                )}
                              </div>
                              {budget.status === "active" && (
                                <Button data-testid={`button-close-budget-${budget.id}`} size="sm" variant="outline" className="min-h-11 text-xs" onClick={() => void closeBudget(budget)}>Close budget</Button>
                              )}
                            </div>
                            <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3 lg:grid-cols-4">
                              <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Authorized</p><p data-testid={`value-budget-authorized-${budget.id}`} className="mt-1 font-mono text-xs font-semibold">{formatMoney(budget.authorized_amount)}</p></div>
                              <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Net received</p><p data-testid={`value-budget-received-${budget.id}`} className="mt-1 font-mono text-xs font-semibold">{formatMoney(budget.net_received_amount)}</p></div>
                              <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Committed</p><p data-testid={`value-budget-committed-${budget.id}`} className="mt-1 font-mono text-xs font-semibold">{formatMoney(budget.committed_amount)}</p></div>
                              <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Available to commit</p><p data-testid={`value-budget-available-${budget.id}`} className="mt-1 font-mono text-xs font-semibold text-emerald-800">{formatMoney(budget.available_amount)}</p></div>
                            </div>
                            <form
                              onSubmit={event => void startBudgetPayment(event, budget)}
                              className="mt-3 flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-end"
                            >
                              <label className="flex-1 space-y-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                                Receive funds through Stripe
                                <Input
                                  data-testid={`input-budget-payment-${budget.id}`}
                                  type="number"
                                  min="0.01"
                                  max={budget.remaining_authorization_amount}
                                  step="0.01"
                                  value={fundingPaymentAmounts[budget.id] ?? ""}
                                  onChange={event => setFundingPaymentAmounts(current => ({ ...current, [budget.id]: event.target.value }))}
                                  disabled={budget.status !== "active" || Number(budget.remaining_authorization_amount) <= 0}
                                  placeholder="Amount in USD"
                                  className="mt-1 font-normal normal-case tracking-normal"
                                />
                              </label>
                              <Button
                                data-testid={`button-budget-payment-${budget.id}`}
                                type="submit"
                                size="sm"
                                disabled={
                                  fundingPaymentSubmitting === budget.id ||
                                  budget.status !== "active" ||
                                  Number(budget.remaining_authorization_amount) <= 0 ||
                                  (report?.receipts ?? []).some(receipt => receipt.budget_id === budget.id && ["creating", "pending"].includes(receipt.status)) ||
                                  !isStripeConfigured()
                                }
                              >
                                {fundingPaymentSubmitting === budget.id ? "Starting…" : "Pay budget online"}
                              </Button>
                            </form>
                            {(report?.receipts ?? []).some(receipt => receipt.budget_id === budget.id && ["creating", "pending"].includes(receipt.status)) && (
                              <p className="mt-2 text-[11px] text-amber-800">A Stripe payment is still processing for this budget. Wait for its receipt status before starting another.</p>
                            )}
                            {!isStripeConfigured() && (
                              <p className="mt-2 text-[11px] text-muted-foreground">Stripe online funding is not configured for this environment.</p>
                            )}
                          </article>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-3">
                    <div>
                      <h3 className="flex items-center gap-2 text-sm font-bold"><CircleDollarSign className="h-4 w-4 text-primary" /> Record a commitment</h3>
                      <p className="mt-1 text-xs text-muted-foreground">Reservation against an open request, toward its documented costs of helping. No money moves when the commitment is recorded, and sponsor funds never pay a helper — helping is volunteer.</p>
                    </div>
                    <form onSubmit={submitAllocation} className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
                      <label className="block space-y-1.5 text-xs font-semibold">
                        Active budget
                        <select data-testid="select-allocation-budget" value={allocationForm.budget_id} onChange={e => setAllocationForm(v => ({ ...v, budget_id: e.target.value, request_id: "" }))} required className="w-full rounded-md border border-input bg-background px-3 py-2.5 text-sm font-normal">
                          <option value="">Select budget</option>
                          {budgets.filter(budget => budget.status === "active").map(budget => <option key={budget.id} value={budget.id}>{budget.name} · {budget.fiscal_year} · {formatMoney(budget.available_amount)} available{budget.category ? ` · ${HELP_CATEGORY_LABELS[budget.category as HelpCategory] ?? budget.category} only` : ""}</option>)}
                        </select>
                      </label>
                      <label className="block space-y-1.5 text-xs font-semibold">
                        Open request in your jurisdiction
                        <select data-testid="select-allocation-request" value={allocationForm.request_id} onChange={e => setAllocationForm(v => ({ ...v, request_id: e.target.value }))} required className="w-full rounded-md border border-input bg-background px-3 py-2.5 text-sm font-normal">
                          <option value="">Select open request</option>
                          {allocationRequests.map(request => <option key={request.id} value={request.id}>#{request.id} · {request.title}</option>)}
                        </select>
                      </label>
                      <label className="block space-y-1.5 text-xs font-semibold">
                        Commitment amount (USD)
                        <Input data-testid="input-allocation-amount" type="number" min="0.01" step="0.01" value={allocationForm.amount} onChange={e => setAllocationForm(v => ({ ...v, amount: e.target.value }))} required placeholder="0.00" />
                      </label>
                      <label className="block space-y-1.5 text-xs font-semibold">
                        Notes <span className="font-normal text-muted-foreground">optional</span>
                        <textarea data-testid="input-allocation-notes" value={allocationForm.notes} onChange={e => setAllocationForm(v => ({ ...v, notes: e.target.value }))} rows={2} maxLength={500} placeholder="Purpose or internal reference" className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm font-normal" />
                      </label>
                      <Button data-testid="button-submit-allocation" type="submit" className="w-full" disabled={allocationSubmitting || !budgets.some(b => b.status === "active") || allocationRequests.length === 0}>
                        {allocationSubmitting ? "Recording commitment…" : "Record approved commitment"}
                      </Button>
                      {allocationRequests.length === 0 && <p data-testid="state-open-requests-empty" className="text-xs text-muted-foreground">{allocationBudget?.category ? `There are no open ${HELP_CATEGORY_LABELS[allocationBudget.category as HelpCategory] ?? allocationBudget.category} requests in your jurisdiction for this category budget.` : "There are no open requests in your jurisdiction available to commit against."}</p>}
                    </form>
                  </div>
                </div>

                <div className="border-t border-border pt-4">
                  <div className="mb-3 flex items-end justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold">Stripe receipt register</h3>
                      <p className="mt-1 text-xs text-muted-foreground">Receipts are confirmed only by signed Stripe events; settlement availability is tracked separately.</p>
                    </div>
                    <span className="font-mono text-xs text-muted-foreground">{report?.receipts.length ?? 0} records</span>
                  </div>
                  {(report?.receipts.length ?? 0) === 0 ? (
                    <div data-testid="state-receipts-empty" className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">No online receipts have been confirmed.</div>
                  ) : (
                    <div className="space-y-2">
                      {(report?.receipts ?? []).map(receipt => (
                        <article data-testid={`row-receipt-${receipt.id}`} key={receipt.id} className="rounded-xl border border-border bg-background px-3.5 py-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold">{receipt.budget_name}</p>
                              <p className="mt-1 text-[11px] text-muted-foreground">
                                {new Date(receipt.created_at).toLocaleDateString()}
                                {receipt.stripe_payment_intent_id && ` · Stripe ${receipt.stripe_payment_intent_id.slice(-8)}`}
                              </p>
                            </div>
                            <span data-testid={`status-receipt-${receipt.id}`} className="rounded-full bg-blue-100 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-blue-900">
                              {receipt.refunded_amount !== "0.00" && !receipt.refund_net_verified
                                ? "Refund · reconciling"
                                : receipt.status === "refunded"
                                  ? "Refunded"
                                  : receipt.status === "partially_refunded"
                                    ? "Partially refunded"
                                    : receipt.status === "succeeded"
                                      ? receipt.settlement_status === "available" ? "Available" : "Confirmed · settling"
                                      : statusLabel(receipt.status)}
                            </span>
                          </div>
                          <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                            <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Gross received</p><p className="mt-1 font-mono font-semibold">{formatMoney(receipt.gross_amount)}</p></div>
                            <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Stripe fee</p><p className="mt-1 font-mono font-semibold">{formatMoney(receipt.stripe_fee_amount)}</p></div>
                            <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Refunded</p><p className="mt-1 font-mono font-semibold">{formatMoney(receipt.refunded_amount)}</p></div>
                            <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Net after refunds</p><p className="mt-1 font-mono font-semibold">{receipt.net_after_refunds == null ? "Awaiting Stripe" : formatMoney(receipt.net_after_refunds)}</p></div>
                            {receipt.net_disputed_amount !== "0.00" && (
                              <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Dispute hold</p><p className="mt-1 font-mono font-semibold">{formatMoney(receipt.net_disputed_amount)}</p></div>
                            )}
                            {receipt.net_disputed_amount !== "0.00" && (
                              <div><p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Net after disputes</p><p className="mt-1 font-mono font-semibold">{receipt.net_after_disputes == null ? "Awaiting Stripe" : formatMoney(receipt.net_after_disputes)}</p></div>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </div>

                <div className="border-t border-border pt-4">
                  <div className="mb-3 flex items-end justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold">Commitment register</h3>
                      <p className="mt-1 text-xs text-muted-foreground">Approved reservations grouped by their linked request.</p>
                    </div>
                    <span className="font-mono text-xs text-muted-foreground">{report?.allocations.length ?? 0} records</span>
                  </div>
                  {!report?.allocations.length ? (
                    <div data-testid="state-allocations-empty" className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">No commitments recorded. New reservations will appear here.</div>
                  ) : (
                    <div className="space-y-2">
                      {report.allocations.map(allocation => (
                        <article data-testid={`row-allocation-${allocation.id}`} key={allocation.id} className="flex flex-col gap-2 rounded-xl border border-border bg-background px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p data-testid={`text-allocation-request-${allocation.id}`} className="truncate text-sm font-semibold">{allocation.request_title}</p>
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {allocation.budget_name} · {allocation.fiscal_year} · {allocation.request_category} · {statusLabel(allocation.request_status)}
                            </p>
                            {allocation.notes && <p className="mt-1 text-xs text-muted-foreground">{allocation.notes}</p>}
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              Stripe transfer associated: {formatMoney(allocation.transfer_amount)} · Confirmed bank payout: {formatMoney(allocation.bank_paid_amount)}
                            </p>
                            {allocation.bank_payouts.map(payout => (
                              <p key={`${allocation.id}-${payout.reference}`} className="mt-1 text-[10px] text-muted-foreground">
                                Bank payout {payout.reference} · {statusLabel(payout.status)} · {formatMoney(payout.matched_amount)}
                              </p>
                            ))}
                          </div>
                          <div className="flex items-center justify-between gap-4 sm:justify-end">
                            <span data-testid={`status-allocation-${allocation.id}`} className="rounded-full bg-cyan-100 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-cyan-900">{allocation.status}</span>
                            <span data-testid={`value-allocation-${allocation.id}`} className="font-mono text-sm font-bold">{formatMoney(allocation.amount)}</span>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </section>

        {/* County Kindness Index */}
        {kindnessIndex !== null && (
          <div className="bg-gradient-to-br from-primary/15 via-primary/5 to-background border border-primary/25 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-2">
              <BarChart2 className="w-4 h-4 text-primary" />
              <span className="text-xs font-black uppercase tracking-widest text-primary">County Kindness Index</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-background/40 rounded-xl p-3 text-center">
                <div className="text-2xl font-black text-primary">{kindnessIndex.completed.toLocaleString()}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">Helpers Helped</div>
              </div>
              <div className="bg-background/40 rounded-xl p-3 text-center">
                <div className={`text-2xl font-black ${kindnessIndex.pool_health >= 75 ? "text-green-400" : kindnessIndex.pool_health >= 40 ? "text-yellow-400" : "text-red-400"}`}>
                  {kindnessIndex.pool_health}%
                </div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">Pool Health</div>
              </div>
              <div className="bg-background/40 rounded-xl p-3 text-center">
                <div className="text-2xl font-black text-green-400">{kindnessIndex.active_helpers}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">Active Helpers</div>
              </div>
              <div className="bg-background/40 rounded-xl p-3 text-center">
                <div className="text-2xl font-black text-purple-400">{kindnessIndex.completions_30d}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">This Month</div>
              </div>
            </div>
          </div>
        )}

        {/* Self-Onboarding: Sponsor Settings & Configuration */}
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <button
            onClick={() => setShowSettings(v => !v)}
            className="w-full flex items-center justify-between px-4 py-3.5 hover:bg-muted/40 transition-colors"
          >
            <div className="flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-muted-foreground" />
              <span className="text-sm font-bold">County Configuration</span>
            </div>
            <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${showSettings ? "rotate-180" : ""}`} />
          </button>
          {showSettings && (
            <div className="border-t border-border px-4 pb-4 pt-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-muted/60 rounded-xl p-3">
                  <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">County</div>
                  <div className="text-sm font-black">{sponsor.county}</div>
                </div>
                <div className="bg-muted/60 rounded-xl p-3">
                  <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">State</div>
                  <div className="text-sm font-black">{sponsor.state}</div>
                </div>
                {sponsor.city && (
                  <div className="bg-muted/60 rounded-xl p-3 col-span-2">
                    <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">City</div>
                    <div className="text-sm font-black">{sponsor.city}</div>
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Request a Settings Change</div>
                <div className="space-y-2">
                  <Input
                    placeholder="Desired hourly rate minimum (e.g. $17.50)"
                    value={settingsNote}
                    onChange={e => setSettingsNote(e.target.value)}
                    maxLength={200}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full"
                    disabled={!settingsNote.trim() || settingsSubmitting}
                    onClick={async () => {
                      if (!settingsNote.trim()) return;
                      setSettingsSubmitting(true);
                      try {
                        const res = await fetch(`${BASE}/api/civic/suggestions`, {
                          method: "POST",
                          headers: { ...authHeaders(), "Content-Type": "application/json" },
                          body: JSON.stringify({
                            name: `[Settings Change] ${sponsor.entity_name}`,
                            category: "other",
                            description: `County: ${sponsor.county}, ${sponsor.state}. Requested change: ${settingsNote}`,
                          }),
                        });
                        if (!res.ok) throw new Error("Failed");
                        toast({ title: "Request submitted", description: "An admin will review your settings change." });
                        setSettingsNote("");
                        setShowSettings(false);
                      } catch {
                        toast({ title: "Error", description: "Could not submit request.", variant: "destructive" });
                      } finally {
                        setSettingsSubmitting(false);
                      }
                    }}
                  >
                    <Send className="w-3.5 h-3.5 mr-1.5" />
                    {settingsSubmitting ? "Submitting…" : "Submit Change Request"}
                  </Button>
                </div>
                <p className="text-[10px] text-muted-foreground leading-relaxed">
                  Pool targets and community IDs are configured by Niakofa admins. Submit a change request and we'll update your settings within 24 hours.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Bulk tool — submits multiple requests in one batch */}
        {bulkMode && (
          <form onSubmit={handleBulkSubmit} className="bg-card border border-primary/30 rounded-2xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm flex items-center gap-2">
                <Layers className="w-4 h-4 text-primary" /> Bulk Community Needs
              </h2>
              <span className="text-xs text-muted-foreground">{bulkForms.filter(f => f.title.trim()).length} ready</span>
            </div>
            {bulkForms.map((bf, idx) => (
              <div key={idx} className="border border-border rounded-xl p-3 space-y-2 relative">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-muted-foreground">Request #{idx + 1}</span>
                  {bulkForms.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setBulkForms(fs => fs.filter((_, i) => i !== idx))}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <Input
                  placeholder="Title *"
                  value={bf.title}
                  onChange={e => setBulkForms(fs => fs.map((f, i) => i === idx ? { ...f, title: e.target.value } : f))}
                  maxLength={80}
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={bf.category}
                    onChange={e => setBulkForms(fs => fs.map((f, i) => i === idx ? { ...f, category: e.target.value } : f))}
                    className="rounded-md border border-input bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <select
                    value={bf.urgency}
                    onChange={e => setBulkForms(fs => fs.map((f, i) => i === idx ? { ...f, urgency: e.target.value } : f))}
                    className="rounded-md border border-input bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    {URGENCY_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
                <Input
                  placeholder="Neighborhood (optional)"
                  value={bf.neighborhood}
                  onChange={e => setBulkForms(fs => fs.map((f, i) => i === idx ? { ...f, neighborhood: e.target.value } : f))}
                  maxLength={80}
                />
              </div>
            ))}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setBulkForms(fs => [...fs, { ...BLANK_FORM }])}
              >
                + Add Another
              </Button>
              <Button type="submit" disabled={bulkSubmitting} className="flex-1">
                {bulkSubmitting ? (
                  <RefreshCw className="w-4 h-4 animate-spin mr-2" />
                ) : (
                  <Layers className="w-4 h-4 mr-2" />
                )}
                {bulkSubmitting ? "Posting…" : `Post ${bulkForms.filter(f => f.title.trim()).length || ""} Requests`}
              </Button>
              <Button type="button" variant="outline" onClick={() => setBulkMode(false)}>Cancel</Button>
            </div>
          </form>
        )}

        {/* Post form */}
        {showForm && !bulkMode && (
          <form
            onSubmit={handleSubmit}
            className="bg-card border border-border rounded-2xl p-4 space-y-3"
          >
            <h2 className="font-semibold text-sm flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-primary" />
              Post a Community Need
            </h2>

            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Title *</label>
              <Input
                name="title"
                value={form.title}
                onChange={handleChange}
                placeholder="e.g. Grocery delivery for elderly residents"
                maxLength={80}
                required
              />
            </div>

            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Description</label>
              <textarea
                name="description"
                value={form.description}
                onChange={handleChange}
                placeholder="Details about who needs help, where, and any special notes…"
                rows={3}
                maxLength={1000}
                className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring resize-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Category</label>
                <select
                  name="category"
                  value={form.category}
                  onChange={handleChange}
                  className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Urgency</label>
                <select
                  name="urgency"
                  value={form.urgency}
                  onChange={handleChange}
                  className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {URGENCY_OPTS.map(o => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">
                  <MapPin className="inline w-3 h-3 mr-1" />
                  Neighborhood
                </label>
                <Input
                  name="neighborhood"
                  value={form.neighborhood}
                  onChange={handleChange}
                  placeholder="e.g. Stop Six"
                  maxLength={80}
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Est. hours</label>
                <Input
                  name="estimated_hours"
                  type="number"
                  min="0.5"
                  max="24"
                  step="0.25"
                  value={form.estimated_hours}
                  onChange={handleChange}
                  placeholder="e.g. 2"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <Button type="submit" disabled={submitting} className="flex-1">
                {submitting ? (
                  <RefreshCw className="w-4 h-4 animate-spin mr-2" />
                ) : (
                  <Send className="w-4 h-4 mr-2" />
                )}
                {submitting ? "Posting…" : "Post Need"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}

        {/* Request list */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold">Your Civic Requests</h2>
            <button
              className="min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-white/10"
              onClick={loadRequests}
              title="Refresh"
              aria-label="Refresh your civic requests"
            >
              <RefreshCw className={`w-4 h-4 ${loadingRequests ? "animate-spin" : ""}`} />
            </button>
          </div>

          {loadingRequests ? (
            <div className="flex justify-center py-8">
              <div className="w-6 h-6 border-4 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : requestsLoadFailed && requests.length === 0 ? (
            <div role="alert" className="text-center py-10 text-muted-foreground space-y-3">
              <AlertCircle className="w-10 h-10 mx-auto opacity-40" />
              <p className="text-sm">
                Couldn&rsquo;t load your civic requests — this isn&rsquo;t an empty list,
                and your posted needs haven&rsquo;t vanished.
              </p>
              <Button variant="outline" className="min-h-11" onClick={loadRequests}>Try again</Button>
            </div>
          ) : !requestsLoadFailed && requests.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground">
              <ClipboardList className="w-10 h-10 mx-auto mb-2 opacity-40" />
              <p className="text-sm">No community needs posted yet.</p>
              <p className="text-xs mt-1">Tap "New Need" to dispatch your first request.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {requestsLoadFailed && requests.length > 0 && (
                <div role="alert" className="flex flex-col items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-muted-foreground">
                    Couldn&rsquo;t refresh — showing your last loaded civic requests.
                  </p>
                  <Button variant="outline" className="min-h-11 shrink-0" onClick={loadRequests}>Try again</Button>
                </div>
              )}
              {requests.map(r => (
                <div
                  key={r.id}
                  className="bg-card border border-border rounded-xl px-4 py-3 space-y-1"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-medium leading-snug flex-1">{r.title}</p>
                    <span className={`text-xs font-medium shrink-0 ${STATUS_COLOR[r.status] ?? "text-muted-foreground"}`}>
                      {statusLabel(r.status)}
                    </span>
                  </div>
                  {r.description && (
                    <p className="text-xs text-muted-foreground line-clamp-2">{r.description}</p>
                  )}
                  <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                    <span>{r.category}</span>
                    <span className="capitalize">{r.urgency} urgency</span>
                    {r.neighborhood && (
                      <span className="flex items-center gap-0.5">
                        <MapPin className="w-3 h-3" />{r.neighborhood}
                      </span>
                    )}
                    <span>{new Date(r.created_at).toLocaleDateString()}</span>
                    {r.completed_at && (
                      <span className="flex items-center gap-0.5 text-emerald-400">
                        <CheckCircle2 className="w-3 h-3" />
                        Completed {new Date(r.completed_at).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {fundingPaymentIntent && (
        <StripePaymentModal
          clientSecret={fundingPaymentIntent.clientSecret}
          amount={fundingPaymentIntent.amount}
          description="This payment is a municipal budget receipt. New commitments wait for Stripe's signed receipt and available settlement."
          returnUrl={`${window.location.origin}${window.location.pathname}`}
          onSuccess={() => void finishBudgetPayment(false)}
          onSkip={() => void finishBudgetPayment(true)}
          onClose={() => void finishBudgetPayment(true)}
        />
      )}
    </div>
  );
}
