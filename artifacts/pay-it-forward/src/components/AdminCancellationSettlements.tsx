import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { authHeaders } from "@/lib/auth";
import { AlertTriangle, CheckCircle2, Clock, Loader2, RefreshCw } from "lucide-react";

interface CancellationSettlement {
  id: number;
  request_id: number;
  actor: string;
  stage: string;
  payment_type: string;
  gross_cents: number;
  helper_payout_cents: number;
  requester_refund_cents: number;
  disputed_cents: number;
  dispute_note: string | null;
  status: string;
  evidence: Record<string, unknown> | null;
  evidence_due_at: string | null;
  decision_due_at: string | null;
  dispute_decision_due_at: string | null;
  appeal_decision_due_at: string | null;
}

export function AdminCancellationSettlements() {
  const [rows, setRows] = useState<CancellationSettlement[]>([]);
  const [loading, setLoading] = useState(true);
  const [workingId, setWorkingId] = useState<number | null>(null);
  const [completedShares, setCompletedShares] = useState<Record<number, string>>({});
  const [verifiedTravels, setVerifiedTravels] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState<Record<number, string>>({});

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/cancellation-settlements", { headers: authHeaders() });
      if (!response.ok) throw new Error("Could not load cancellation reviews.");
      setRows(await response.json() as CancellationSettlement[]);
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : "Could not load cancellation reviews", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const resolve = async (row: CancellationSettlement, decision: "review" | "helper" | "requester") => {
    setWorkingId(row.id);
    try {
      const review = decision === "review";
      const url = review
        ? `/api/admin/cancellation-settlements/${row.id}/resolve`
        : `/api/admin/cancellation-settlements/${row.id}/resolve-dispute`;
      const body = review
        ? row.stage === "after_work_started"
          ? { completed_share: Number(completedShares[row.id] ?? "0") / 100, note: notes[row.id] }
          : {
              arrival_confirmed: false,
              verified_travel_cents: Math.round(Number(verifiedTravels[row.id] ?? "0") * 100),
              note: notes[row.id],
            }
        : { award_to: decision, note: notes[row.id] };
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({})) as { error?: string; status?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not record the decision.");
      toast({ title: "Decision saved", description: result.status ?? "Settlement updated." });
      await refresh();
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : "Decision failed", variant: "destructive" });
    } finally {
      setWorkingId(null);
    }
  };

  if (loading) return <div className="flex items-center justify-center gap-2 py-10 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading cancellation reviews…</div>;

  return (
    <section className="space-y-4">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-black">Cancellation reviews</h2>
          <p className="text-sm text-muted-foreground">Review evidence, decide supported work, and resolve only the disputed amount.</p>
        </div>
        <Button variant="outline" className="min-h-11" onClick={() => void refresh()} aria-label="Refresh cancellation reviews">
          <RefreshCw className="h-4 w-4" />
        </Button>
      </header>
      {rows.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">No cancellation reviews need action.</div>
      ) : rows.map((row) => {
        const evidence = row.evidence ?? {};
        const evidenceText = typeof evidence["helper_evidence_note"] === "string" ? evidence["helper_evidence_note"] : null;
        const evidenceShare = typeof evidence["helper_completed_share"] === "number" ? evidence["helper_completed_share"] : undefined;
        const travelClaimCents = typeof evidence["helper_travel_claim_cents"] === "number" ? evidence["helper_travel_claim_cents"] : undefined;
        const due = row.status === "appeal_pending"
          ? row.appeal_decision_due_at
          : ["disputed", "dispute_pending"].includes(row.status)
            ? row.dispute_decision_due_at
            : row.decision_due_at;
        return (
          <article key={row.id} className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-black">Request #{row.request_id} · {row.stage.replaceAll("_", " ")}</p>
                <p className="text-xs text-muted-foreground mt-1">Accepted compensation ${(row.gross_cents / 100).toFixed(2)} · {row.payment_type}</p>
              </div>
              <span className="rounded-full bg-amber-500/10 px-2.5 py-1 text-xs font-bold text-amber-300">{row.status.replaceAll("_", " ")}</span>
            </div>
            {due && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Clock className="h-3.5 w-3.5" /> Decision deadline: {new Date(due).toLocaleString()}</p>}
            {evidenceText && (
              <div className="rounded-xl bg-muted/50 p-3 text-sm">
                <p className="text-xs font-black uppercase text-muted-foreground mb-1">Helper evidence</p>
                <p>{evidenceText}</p>
                {evidenceShare != null && <p className="mt-1 text-xs">Helper’s completed-work estimate: {Math.round(evidenceShare * 100)}%</p>}
                {travelClaimCents != null && travelClaimCents > 0 && (
                  <p className="mt-1 text-xs">Helper’s documented travel claim: ${(travelClaimCents / 100).toFixed(2)}</p>
                )}
              </div>
            )}
            {row.dispute_note && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
                <p className="flex items-center gap-1.5 text-xs font-black uppercase text-amber-300"><AlertTriangle className="h-3.5 w-3.5" /> Dispute: ${(row.disputed_cents / 100).toFixed(2)}</p>
                <p className="mt-1">{row.dispute_note}</p>
              </div>
            )}
            {row.status === "needs_review" && (
              <div className="space-y-2">
                {row.stage === "after_work_started" && (
                  <label className="block text-sm font-bold">
                    Verified completed share
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      value={completedShares[row.id] ?? String(Math.round((evidenceShare ?? 0) * 100))}
                      onChange={(event) => setCompletedShares((prev) => ({ ...prev, [row.id]: String(Math.min(100, Math.max(0, Number(event.target.value)))) }))}
                      className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 text-base"
                    />
                    <span className="text-xs text-muted-foreground">Enter a percent from 0 to 100.</span>
                  </label>
                )}
                {evidence["prework_travel_review"] === true && (
                  <label className="block text-sm font-bold">
                    Verified travel reimbursement ($)
                    <input
                      type="number"
                      min="0"
                      max={((travelClaimCents ?? 0) / 100).toFixed(2)}
                      step="0.01"
                      value={verifiedTravels[row.id] ?? ((travelClaimCents ?? 0) / 100).toFixed(2)}
                      onChange={(event) => setVerifiedTravels((prev) => ({
                        ...prev,
                        [row.id]: String(Math.max(0, Math.min((travelClaimCents ?? 0) / 100, Number(event.target.value)))),
                      }))}
                      className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 text-base"
                    />
                    <span className="text-xs text-muted-foreground">Verify the receipts and prior authorization; policy caps still apply.</span>
                  </label>
                )}
                <textarea
                  value={notes[row.id] ?? ""}
                  onChange={(event) => setNotes((prev) => ({ ...prev, [row.id]: event.target.value }))}
                  placeholder="Decision record"
                  maxLength={500}
                  className="min-h-20 w-full rounded-xl border border-border bg-background p-3 text-sm"
                />
                <Button className="min-h-11 w-full" disabled={workingId === row.id} onClick={() => void resolve(row, "review")}>
                  {workingId === row.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Apply evidence-based decision
                </Button>
              </div>
            )}
            {(row.status === "dispute_pending" || row.status === "disputed" || row.status === "appeal_pending") && (
              <div className="grid gap-2 sm:grid-cols-2">
                <Button className="min-h-11" disabled={workingId === row.id} onClick={() => void resolve(row, "helper")}>Award held amount to helper</Button>
                <Button variant="outline" className="min-h-11" disabled={workingId === row.id} onClick={() => void resolve(row, "requester")}>Refund held amount</Button>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
