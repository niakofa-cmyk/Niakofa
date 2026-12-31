import { useCallback, useEffect, useRef, useState } from "react";
import { HeartHandshake, Loader2, RefreshCw } from "lucide-react";
import { authHeaders } from "@/lib/auth";
import { PoolContributionPanel } from "@/components/PoolContributionPanel";
import { StripePaymentModal, isStripeConfigured } from "@/components/StripePaymentModal";

/**
 * Community Pool section for /community/pool (and legacy ?tab=pool).
 *
 * The dashboard and Diaspora hub Pool cards have linked here for a while,
 * but CommunityScreen had no "pool" section, so they silently landed on
 * Home. The member endpoints (my-stats / my-ledger / contribute) and the
 * contribution panel already existed; this view wires them together.
 */

interface PoolStats {
  community_name: string;
  balance: number;
  total_contributed: number;
  total_fronted: number;
  total_repaid: number;
  sponsor_count: number;
  pool_pct: number;
  target_reserve_amount: number;
  pool_health_pct: number;
  pool_status: "healthy" | "low" | "critical";
  coverage_helper_hours: number;
}

interface LedgerEntry {
  id: number;
  entry_type: string;
  amount: number;
  created_at: string;
}

const ENTRY_LABELS: Record<string, string> = {
  sponsor_contribution: "Contribution",
  helper_front: "Helper paid from pool",
  guaranteed_minimum: "Guaranteed minimum paid",
  pledge_repayment: "Pay-it-forward repayment",
};

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

export function CommunityPoolView() {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  const [stats, setStats] = useState<PoolStats | null>(null);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState(false);
  const [contributeError, setContributeError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [payment, setPayment] = useState<{ clientSecret: string; amount: number } | null>(null);
  // One idempotency key per contribution attempt: a retry after a network
  // failure reuses it (no duplicate PaymentIntent); a new attempt after
  // success/close gets a fresh key.
  const attemptKeyRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [statsRes, ledgerRes] = await Promise.all([
        fetch(`${base}/api/pool/my-stats`, { headers: authHeaders() }),
        fetch(`${base}/api/pool/my-ledger?limit=10`, { headers: authHeaders() }),
      ]);
      if (!statsRes.ok) {
        const data = (await statsRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? "We couldn't load your Community Pool.");
      }
      setStats((await statsRes.json()) as PoolStats);
      if (ledgerRes.ok) {
        const data = (await ledgerRes.json()) as { entries?: LedgerEntry[] };
        setEntries(Array.isArray(data.entries) ? data.entries : []);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "We couldn't load your Community Pool.");
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleContinue = async () => {
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 10000 || pending) return;
    setPending(true);
    setContributeError(null);
    setSuccess(null);
    attemptKeyRef.current ??= crypto.randomUUID();
    try {
      const res = await fetch(`${base}/api/pool/contribute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": attemptKeyRef.current,
          ...authHeaders(),
        },
        body: JSON.stringify({ amount: parsed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        mode?: string;
        client_secret?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Contribution couldn't be started. Please try again.");
      }
      if (data.mode === "stripe" && data.client_secret) {
        if (!isStripeConfigured()) {
          throw new Error("Card payments aren't configured yet. Please try again later.");
        }
        setPayment({ clientSecret: data.client_secret, amount: parsed });
        return;
      }
      // Development/test mode: recorded directly by the server.
      attemptKeyRef.current = null;
      setAmount("");
      setSuccess("Thank you — your contribution was recorded in the Community Pool.");
      void load();
    } catch (err) {
      setContributeError(
        err instanceof Error ? err.message : "Contribution couldn't be started. Please try again.",
      );
    } finally {
      setPending(false);
    }
  };

  if (loading && !stats) {
    return (
      <div className="flex min-h-[240px] items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading your Community Pool…
      </div>
    );
  }

  if (loadError && !stats) {
    return (
      <section className="space-y-3 rounded-3xl border border-border bg-card p-5 text-center">
        <HeartHandshake className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
        <h2 className="text-base font-black">Community Pool</h2>
        <p className="text-sm text-muted-foreground" role="alert">{loadError}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm font-bold"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Try again
        </button>
      </section>
    );
  }

  if (!stats) return null;

  const statusCopy =
    stats.pool_status === "healthy"
      ? "Healthy — the pool can fund pay-it-forward help as requests come in."
      : stats.pool_status === "low"
        ? "Running low — contributions help the pool fund more pay-it-forward help."
        : "Critical — the pool needs funding before it can fund more pay-it-forward help.";

  return (
    <div className="space-y-3">
      <section className="space-y-3 rounded-3xl border border-primary/30 bg-gradient-to-br from-primary/15 to-background p-5">
        <div className="text-xs font-black uppercase tracking-widest text-primary/80">
          {stats.community_name} Community Pool
        </div>
        <div className="text-4xl font-black">{money(stats.balance)}</div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Fueling pay-it-forward help in your community. {statusCopy}
        </p>
        <div
          className="h-2.5 overflow-hidden rounded-full bg-background/70"
          role="progressbar"
          aria-valuenow={stats.pool_pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Pool is at ${stats.pool_pct}% of its ${money(stats.target_reserve_amount)} reserve target`}
        >
          <div className="h-full rounded-full bg-primary" style={{ width: `${stats.pool_pct}%` }} />
        </div>
        <div className="flex justify-between text-[11px] text-muted-foreground">
          <span>{stats.pool_pct}% of {money(stats.target_reserve_amount)} reserve target</span>
          <span>{stats.coverage_helper_hours.toFixed(1)} helper-hours covered</span>
        </div>
        <dl className="grid grid-cols-3 gap-2 pt-1 text-center">
          <div className="rounded-2xl border border-border/60 bg-background/60 p-3">
            <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Contributed</dt>
            <dd className="mt-1 text-sm font-black">{money(stats.total_contributed)}</dd>
          </div>
          <div className="rounded-2xl border border-border/60 bg-background/60 p-3">
            <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Paid to helpers</dt>
            <dd className="mt-1 text-sm font-black">{money(stats.total_fronted)}</dd>
          </div>
          <div className="rounded-2xl border border-border/60 bg-background/60 p-3">
            <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Paid forward</dt>
            <dd className="mt-1 text-sm font-black">{money(stats.total_repaid)}</dd>
          </div>
        </dl>
        <p className="text-[11px] text-muted-foreground">
          {stats.sponsor_count} {stats.sponsor_count === 1 ? "contributor" : "contributors"} so far.
        </p>
      </section>

      {success && (
        <p className="rounded-2xl border border-success bg-success p-3 text-sm font-medium text-success-foreground" role="status">
          {success}
        </p>
      )}
      {contributeError && (
        <p className="rounded-2xl border border-destructive bg-destructive p-3 text-sm text-destructive-foreground" role="alert">
          {contributeError}
        </p>
      )}

      <PoolContributionPanel
        amount={amount}
        setAmount={(value) => {
          setAmount(value);
          setContributeError(null);
        }}
        pending={pending}
        onContinue={() => void handleContinue()}
      />

      {entries.length > 0 && (
        <section className="space-y-2 rounded-3xl border border-border bg-card p-5" aria-label="Recent pool activity">
          <h2 className="text-sm font-black">Recent pool activity</h2>
          <ul className="divide-y divide-border/60">
            {entries.map((entry) => (
              <li key={entry.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {ENTRY_LABELS[entry.entry_type] ?? entry.entry_type.replace(/_/g, " ")}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {new Date(entry.created_at).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </div>
                </div>
                <span className={`shrink-0 font-black ${entry.amount >= 0 ? "inline-flex rounded-full bg-success px-2 py-0.5 text-success-foreground" : ""}`}>
                  {entry.amount >= 0 ? "+" : "−"}{money(Math.abs(entry.amount))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {payment && (
        <StripePaymentModal
          clientSecret={payment.clientSecret}
          amount={payment.amount}
          description={`Contribution to the ${stats.community_name} Community Pool.`}
          returnUrl={`${window.location.origin}/community/pool`}
          onSuccess={() => {
            setPayment(null);
            attemptKeyRef.current = null;
            setAmount("");
            setSuccess("Thank you — your contribution was received. It may take a moment to appear in the pool balance.");
            void load();
            window.setTimeout(() => void load(), 3000);
          }}
          onSkip={() => setPayment(null)}
          onClose={() => setPayment(null)}
        />
      )}
    </div>
  );
}
