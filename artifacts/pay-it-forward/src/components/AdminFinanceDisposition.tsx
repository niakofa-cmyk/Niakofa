/**
 * Admin Finance — Ledger Reset disposition controls (§11 item 4 remainder).
 *
 * Owner directive (2027-01-02): reset the app's internal ledger so fund
 * balances match verified reality — the Niakofa Stripe balance is $0.00,
 * so every fund balance in the app must read $0. Two audited actions live
 * here, inside the existing /admin panel's Finance area:
 *
 *   1. Benevolence disposition — Enumerate lists every account still
 *      holding a retired benevolence-wallet balance (read-only); Convert
 *      runs the owner-decided conversion into the Pay It Forward Fund
 *      (one pool-ledger credit per account, wallet zeroed, no individual
 *      payout — POST /admin/wallet/benevolence-disposition, #201).
 *   2. Pool reconciliation — lists each community-pool scope's ledger
 *      balance; Reconcile posts ONE documented offsetting entry bringing
 *      that scope to exactly $0 (POST /admin/pool/reconciliation).
 *      Ledger history is never deleted; the correction is an entry with
 *      a stated reason.
 *
 * Both actions are two-step (arm, then confirm) so nothing moves on a
 * single stray tap, and both report exact before/after figures.
 */
import { useCallback, useState } from "react";
import { AlertCircle, HandHeart, Loader2, RefreshCw, Scale } from "lucide-react";
import { getToken } from "@/lib/auth";
import { toast } from "@/hooks/use-toast";

const BASE = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

const DEFAULT_RECONCILE_REASON =
  "Ghost bookkeeping balance from the $5 test contribution (Stripe verified $0.00, owner directive 2027-01-02).";

type BenevolenceAccount = { user_id: number; balance: number; community_id: number | null };
type BenevolenceEnumeration = { accounts: BenevolenceAccount[]; count: number; total: number };
type ConvertedAccount = { user_id: number; balance_before: number; balance_after: number; community_id: number | null };
type ConvertResult = {
  converted: ConvertedAccount[];
  already_converted: ConvertedAccount[];
  total_converted: number;
};
type PoolScope = { community_id: number | null; balance: number; entry_count: number; last_entry_id: number | null };
type ReconcileResult = {
  community_id: number | null;
  balance_before: number;
  offset_amount: number;
  balance_after: number;
  status: string;
  entry_id: number | null;
};

function fmt(amount: number): string {
  return `$${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function scopeLabel(communityId: number | null): string {
  return communityId == null ? "Global / Tarrant County bucket" : `Community #${communityId}`;
}

async function authedFetch(path: string, init?: RequestInit): Promise<Response> {
  const tok = getToken();
  return fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
}

export function AdminFinanceDisposition() {
  // ── Benevolence disposition ──────────────────────────────────────────────
  const [enumeration, setEnumeration] = useState<BenevolenceEnumeration | null>(null);
  const [enumerating, setEnumerating] = useState(false);
  const [convertArmed, setConvertArmed] = useState(false);
  const [converting, setConverting] = useState(false);
  const [convertResult, setConvertResult] = useState<ConvertResult | null>(null);

  const enumerate = useCallback(async () => {
    setEnumerating(true);
    setConvertArmed(false);
    try {
      const res = await authedFetch("/api/admin/wallet/benevolence-disposition");
      if (!res.ok) throw new Error("enumerate failed");
      setEnumeration((await res.json()) as BenevolenceEnumeration);
    } catch {
      toast({ title: "Could not enumerate benevolence balances", variant: "destructive" });
    } finally {
      setEnumerating(false);
    }
  }, []);

  const convert = useCallback(async () => {
    setConverting(true);
    try {
      const res = await authedFetch("/api/admin/wallet/benevolence-disposition", { method: "POST" });
      if (!res.ok) throw new Error("convert failed");
      const result = (await res.json()) as ConvertResult;
      setConvertResult(result);
      setConvertArmed(false);
      toast({ title: `Converted ${fmt(result.total_converted)} to the Pay It Forward Fund` });
      await enumerate();
    } catch {
      toast({ title: "Conversion failed — no balances were changed by this attempt", variant: "destructive" });
    } finally {
      setConverting(false);
    }
  }, [enumerate]);

  // ── Pool reconciliation ──────────────────────────────────────────────────
  const [scopes, setScopes] = useState<PoolScope[] | null>(null);
  const [poolTotal, setPoolTotal] = useState<number | null>(null);
  const [loadingScopes, setLoadingScopes] = useState(false);
  const [reason, setReason] = useState(DEFAULT_RECONCILE_REASON);
  const [armedScope, setArmedScope] = useState<string | null>(null);
  const [reconcilingScope, setReconcilingScope] = useState<string | null>(null);
  const [reconcileResults, setReconcileResults] = useState<Record<string, ReconcileResult>>({});

  const loadScopes = useCallback(async () => {
    setLoadingScopes(true);
    setArmedScope(null);
    try {
      const res = await authedFetch("/api/admin/pool/reconciliation");
      if (!res.ok) throw new Error("load failed");
      const data = (await res.json()) as { scopes: PoolScope[]; total: number };
      setScopes(data.scopes);
      setPoolTotal(data.total);
    } catch {
      toast({ title: "Could not load pool balances", variant: "destructive" });
    } finally {
      setLoadingScopes(false);
    }
  }, []);

  const reconcile = useCallback(
    async (scope: PoolScope) => {
      const key = scope.community_id == null ? "global" : `community:${scope.community_id}`;
      setReconcilingScope(key);
      try {
        const res = await authedFetch("/api/admin/pool/reconciliation", {
          method: "POST",
          body: JSON.stringify({ community_id: scope.community_id, reason: reason.trim() }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? "reconcile failed");
        }
        const result = (await res.json()) as ReconcileResult;
        setReconcileResults((prev) => ({ ...prev, [key]: result }));
        setArmedScope(null);
        toast({
          title:
            result.status === "already_zero"
              ? `${scopeLabel(scope.community_id)} is already $0.00`
              : `${scopeLabel(scope.community_id)} reconciled to $0.00`,
        });
        await loadScopes();
      } catch (error) {
        toast({
          title: error instanceof Error ? error.message : "Reconciliation failed",
          variant: "destructive",
        });
      } finally {
        setReconcilingScope(null);
      }
    },
    [loadScopes, reason],
  );

  return (
    <div className="space-y-4">
      <div className="text-xs font-black uppercase tracking-wider text-muted-foreground px-1">
        Ledger Reset — Disposition &amp; Reconciliation
      </div>

      {/* ── Benevolence disposition ─────────────────────────────────────── */}
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <HandHeart className="w-4 h-4 text-primary" />
          <span className="text-xs font-black uppercase tracking-wider">Benevolence Balances → Pay It Forward Fund</span>
        </div>
        <p className="text-xs text-muted-foreground">
          Owner decision (2027-01-01): every outstanding benevolence-wallet balance converts into the
          community pool (the Pay It Forward Fund) in the ledger — no individual payout, ever. Enumerate
          first to see exactly what a conversion would move; converting is idempotent.
        </p>
        <button
          onClick={() => { void enumerate(); }}
          disabled={enumerating}
          style={{ touchAction: "manipulation" }}
          className="w-full h-11 rounded-xl border border-primary/40 bg-primary/10 text-primary text-sm font-black disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {enumerating ? <><Loader2 className="w-4 h-4 animate-spin" /> Enumerating…</> : <><RefreshCw className="w-4 h-4" /> Enumerate Balances</>}
        </button>

        {enumeration && (
          <div className="space-y-2">
            {enumeration.count === 0 ? (
              <p className="text-xs text-green-400 font-bold">No outstanding benevolence balances — every wallet already reads $0.00.</p>
            ) : (
              <>
                <div className="divide-y divide-border border border-border rounded-xl overflow-hidden">
                  {enumeration.accounts.map((account) => (
                    <div key={account.user_id} className="flex items-center justify-between px-3 py-2 text-xs">
                      <span className="font-bold">User #{account.user_id}</span>
                      <span className="text-muted-foreground">{scopeLabel(account.community_id)}</span>
                      <span className="font-black tabular-nums">{fmt(account.balance)}</span>
                    </div>
                  ))}
                </div>
                <p className="text-xs font-bold">
                  {enumeration.count} account{enumeration.count === 1 ? "" : "s"} · total {fmt(enumeration.total)} would convert.
                </p>
                {!convertArmed ? (
                  <button
                    onClick={() => setConvertArmed(true)}
                    style={{ touchAction: "manipulation" }}
                    className="w-full h-11 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-sm font-black flex items-center justify-center gap-2"
                  >
                    Convert All to the Pay It Forward Fund
                  </button>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-start gap-2 bg-destructive/10 border border-destructive/30 rounded-xl px-3 py-2 text-[11px] text-destructive">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        This zeroes {enumeration.count} wallet{enumeration.count === 1 ? "" : "s"} and credits{" "}
                        {fmt(enumeration.total)} to the pool ledger. It cannot pay any individual and cannot be
                        re-run twice for the same account.
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => { void convert(); }}
                        disabled={converting}
                        style={{ touchAction: "manipulation" }}
                        className="flex-1 h-11 rounded-xl bg-destructive text-destructive-foreground text-sm font-black disabled:opacity-50 flex items-center justify-center gap-2"
                      >
                        {converting ? <><Loader2 className="w-4 h-4 animate-spin" /> Converting…</> : "Confirm Conversion"}
                      </button>
                      <button
                        onClick={() => setConvertArmed(false)}
                        disabled={converting}
                        style={{ touchAction: "manipulation" }}
                        className="h-11 px-4 rounded-xl border border-border text-sm font-bold disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {convertResult && (
          <div className="bg-green-500/10 border border-green-500/30 rounded-xl px-3 py-2 text-[11px] space-y-1">
            <p className="font-black text-green-400">Conversion recorded</p>
            {convertResult.converted.map((account) => (
              <p key={account.user_id} className="tabular-nums">
                User #{account.user_id}: {fmt(account.balance_before)} → {fmt(account.balance_after)} ({scopeLabel(account.community_id)})
              </p>
            ))}
            {convertResult.already_converted.map((account) => (
              <p key={account.user_id} className="tabular-nums text-muted-foreground">
                User #{account.user_id}: already converted earlier ({fmt(account.balance_before)} was zeroed without a second credit)
              </p>
            ))}
            <p className="font-bold">Total converted this run: {fmt(convertResult.total_converted)}</p>
          </div>
        )}
      </div>

      {/* ── Pool reconciliation ─────────────────────────────────────────── */}
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Scale className="w-4 h-4 text-primary" />
          <span className="text-xs font-black uppercase tracking-wider">Pool Ledger Reconciliation to $0</span>
        </div>
        <p className="text-xs text-muted-foreground">
          Owner directive (2027-01-02): real funds verified $0.00 in Stripe, so each pool scope&apos;s ledger
          balance must read $0. Reconciling posts ONE offsetting entry with the stated reason — ledger history
          is never deleted. Other money-looking rows (pledges, obligations) are never touched here.
        </p>
        <label className="block space-y-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-muted-foreground">Reason recorded on the entry</span>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={2}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs"
          />
        </label>
        <button
          onClick={() => { void loadScopes(); }}
          disabled={loadingScopes}
          style={{ touchAction: "manipulation" }}
          className="w-full h-11 rounded-xl border border-primary/40 bg-primary/10 text-primary text-sm font-black disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {loadingScopes ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading…</> : <><RefreshCw className="w-4 h-4" /> Load Pool Balances</>}
        </button>

        {scopes && (
          <div className="space-y-2">
            {scopes.length === 0 ? (
              <p className="text-xs text-green-400 font-bold">The pool ledger is empty — balance already $0.00.</p>
            ) : (
              scopes.map((scope) => {
                const key = scope.community_id == null ? "global" : `community:${scope.community_id}`;
                const result = reconcileResults[key];
                const isArmed = armedScope === key;
                const isReconciling = reconcilingScope === key;
                return (
                  <div key={key} className="border border-border rounded-xl px-3 py-2 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold">{scopeLabel(scope.community_id)}</span>
                      <span className="text-muted-foreground">{scope.entry_count} entries</span>
                      <span className={`font-black tabular-nums ${scope.balance === 0 ? "text-green-400" : ""}`}>
                        {fmt(scope.balance)}
                      </span>
                    </div>
                    {result && (
                      <p className="text-[11px] text-green-400 tabular-nums">
                        {result.status === "already_zero"
                          ? `Already $0.00 — nothing written.`
                          : `Offset ${fmt(result.offset_amount)} written (entry #${result.entry_id}): ${fmt(result.balance_before)} → ${fmt(result.balance_after)}.`}
                      </p>
                    )}
                    {scope.balance !== 0 && (
                      !isArmed ? (
                        <button
                          onClick={() => setArmedScope(key)}
                          style={{ touchAction: "manipulation" }}
                          className="w-full h-10 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-xs font-black"
                        >
                          Reconcile to $0.00
                        </button>
                      ) : (
                        <div className="flex gap-2">
                          <button
                            onClick={() => { void reconcile(scope); }}
                            disabled={isReconciling || !reason.trim()}
                            style={{ touchAction: "manipulation" }}
                            className="flex-1 h-10 rounded-xl bg-destructive text-destructive-foreground text-xs font-black disabled:opacity-50 flex items-center justify-center gap-2"
                          >
                            {isReconciling ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Reconciling…</> : `Confirm: post ${fmt(-scope.balance)} offset`}
                          </button>
                          <button
                            onClick={() => setArmedScope(null)}
                            disabled={isReconciling}
                            style={{ touchAction: "manipulation" }}
                            className="h-10 px-3 rounded-xl border border-border text-xs font-bold disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      )
                    )}
                  </div>
                );
              })
            )}
            {poolTotal != null && (
              <p className="text-xs font-bold">All scopes total: {fmt(poolTotal)}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
