/**
 * Admin — Account Labels management (account-labels spec, slice B).
 *
 * Slice A (#205) made profiles show the truth: the account KIND as a
 * plain identity line, role badges, and earned markers. This panel is
 * where an admin changes the facts behind those labels, per the spec:
 *
 *   - Grant / revoke the grantable roles — steward (scoped to one
 *     community pool) and vendor. Helper and sponsor are NOT grantable:
 *     they are earned through the helper covenant and the sponsor flow,
 *     and the server refuses an admin grant of either.
 *   - Record verification (unverified / pending / verified) for the
 *     account. "Verified" asserts the org's existence was checked —
 *     never 501(c)(3) status or tax deductibility.
 *   - Role history: every grant ever recorded, revoked rows included —
 *     revocation is a timestamp on the row, never a delete.
 *
 * The Anchor Sponsor threshold card (AdminAnchorThreshold below) lives
 * in the Configure area's Settings tab: anchor status itself is always
 * computed from settled, receipt-verified underwriting — the threshold
 * only sets the bar, it never confers the marker.
 *
 * Labels are money-blind: nothing here touches standing, priority,
 * coverage, or money. Revokes are two-step (arm, then confirm).
 */
import { useCallback, useState } from "react";
import { BadgeCheck, History, Loader2, Search, ShieldCheck, Tag } from "lucide-react";
import { getToken } from "@/lib/auth";
import { toast } from "@/hooks/use-toast";

const BASE = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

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

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? fallback;
}

type RoleGrant = {
  id: number;
  role: string;
  scope_community_id: number | null;
  granted_by: number | null;
  granted_at: string;
  revoked_at: string | null;
  revoked_by: number | null;
};
type Verification = {
  id: number;
  subject: string;
  state: string;
  verified_by: number | null;
  verified_at: string | null;
  note: string | null;
  updated_at: string;
};
type LabelDetail = {
  user: { id: number; name: string; username: string | null; email: string; account_kind: string | null };
  labels: {
    kind: string;
    roles: { role: string; scope_community_id: number | null }[];
    markers: string[];
  };
  role_history: RoleGrant[];
  verifications: Verification[];
};

function fmtDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function AdminAccountLabels() {
  const [userIdInput, setUserIdInput] = useState("");
  const [detail, setDetail] = useState<LabelDetail | null>(null);
  const [loading, setLoading] = useState(false);

  const [grantRole, setGrantRole] = useState<"steward" | "vendor">("steward");
  const [grantScope, setGrantScope] = useState("");
  const [granting, setGranting] = useState(false);

  const [armedRevokeId, setArmedRevokeId] = useState<number | null>(null);
  const [revokingId, setRevokingId] = useState<number | null>(null);

  const [verifyState, setVerifyState] = useState("verified");
  const [verifyNote, setVerifyNote] = useState("");
  const [savingVerification, setSavingVerification] = useState(false);

  const load = useCallback(async (userId: number) => {
    setLoading(true);
    setArmedRevokeId(null);
    try {
      const res = await authedFetch(`/api/admin/users/${userId}/labels`);
      if (!res.ok) throw new Error(await errorMessage(res, "Could not load account labels"));
      const data = (await res.json()) as LabelDetail;
      setDetail(data);
      const accountVerification = data.verifications.find((v) => v.subject === "account");
      if (accountVerification) {
        setVerifyState(accountVerification.state);
        setVerifyNote(accountVerification.note ?? "");
      }
    } catch (error) {
      setDetail(null);
      toast({
        title: error instanceof Error ? error.message : "Could not load account labels",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const grant = useCallback(async () => {
    if (!detail) return;
    setGranting(true);
    try {
      const res = await authedFetch(`/api/admin/users/${detail.user.id}/roles`, {
        method: "POST",
        body: JSON.stringify({
          role: grantRole,
          scope_community_id: grantRole === "steward" ? Number(grantScope) : null,
        }),
      });
      if (!res.ok) throw new Error(await errorMessage(res, "Could not grant the role"));
      const result = (await res.json()) as { status: string };
      toast({
        title:
          result.status === "already_granted"
            ? "That role is already granted — nothing changed"
            : `${grantRole === "steward" ? "Steward" : "Vendor"} role granted`,
      });
      await load(detail.user.id);
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : "Could not grant the role",
        variant: "destructive",
      });
    } finally {
      setGranting(false);
    }
  }, [detail, grantRole, grantScope, load]);

  const revoke = useCallback(
    async (grantRow: RoleGrant) => {
      if (!detail) return;
      setRevokingId(grantRow.id);
      try {
        const res = await authedFetch(
          `/api/admin/users/${detail.user.id}/roles/${grantRow.id}/revoke`,
          { method: "POST" },
        );
        if (!res.ok) throw new Error(await errorMessage(res, "Could not revoke the role"));
        toast({ title: "Role revoked — the grant stays in the history below" });
        setArmedRevokeId(null);
        await load(detail.user.id);
      } catch (error) {
        toast({
          title: error instanceof Error ? error.message : "Could not revoke the role",
          variant: "destructive",
        });
      } finally {
        setRevokingId(null);
      }
    },
    [detail, load],
  );

  const saveVerification = useCallback(async () => {
    if (!detail) return;
    setSavingVerification(true);
    try {
      const res = await authedFetch(`/api/admin/users/${detail.user.id}/verification`, {
        method: "PUT",
        body: JSON.stringify({ subject: "account", state: verifyState, note: verifyNote.trim() || null }),
      });
      if (!res.ok) throw new Error(await errorMessage(res, "Could not record the verification"));
      toast({ title: `Verification recorded as ${verifyState}` });
      await load(detail.user.id);
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : "Could not record the verification",
        variant: "destructive",
      });
    } finally {
      setSavingVerification(false);
    }
  }, [detail, verifyState, verifyNote, load]);

  const parsedId = Number(userIdInput);
  const canLoad = Number.isInteger(parsedId) && parsedId > 0;

  return (
    <div className="space-y-4">
      <div className="text-xs font-black uppercase tracking-wider text-muted-foreground px-1">
        Account Labels — Roles &amp; Verification
      </div>

      <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Tag className="w-4 h-4 text-primary" />
          <span className="text-xs font-black uppercase tracking-wider">Look up an account</span>
        </div>
        <p className="text-xs text-muted-foreground">
          Labels tell the truth about what an account is, does, and has proven. Helper comes from the
          helper covenant and Sponsor from the sponsor flow — neither can be granted here. The admin flag
          itself is never a label.
        </p>
        <div className="flex gap-2">
          <input
            value={userIdInput}
            onChange={(e) => setUserIdInput(e.target.value)}
            inputMode="numeric"
            placeholder="Account (user) ID"
            className="flex-1 h-11 rounded-xl border border-border bg-background px-3 text-sm"
          />
          <button
            onClick={() => { if (canLoad) void load(parsedId); }}
            disabled={!canLoad || loading}
            style={{ touchAction: "manipulation" }}
            className="h-11 px-4 rounded-xl border border-primary/40 bg-primary/10 text-primary text-sm font-black disabled:opacity-50 flex items-center gap-2"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />} Load
          </button>
        </div>

        {detail && (
          <div className="space-y-4">
            <div className="border border-border rounded-xl px-3 py-2 space-y-1">
              <p className="text-sm font-black">
                {detail.user.name}
                {detail.user.username ? <span className="text-muted-foreground font-bold"> · @{detail.user.username}</span> : null}
              </p>
              <p className="text-xs text-muted-foreground">
                User #{detail.user.id} · {detail.user.email}
              </p>
              <p className="text-xs">
                Kind: <span className="font-bold capitalize">{detail.labels.kind}</span>
                {" · "}Roles:{" "}
                <span className="font-bold">
                  {detail.labels.roles.length
                    ? detail.labels.roles
                        .map((r) => (r.scope_community_id ? `${r.role} (pool #${r.scope_community_id})` : r.role))
                        .join(", ")
                    : "none"}
                </span>
                {" · "}Markers:{" "}
                <span className="font-bold">
                  {detail.labels.markers.length ? detail.labels.markers.join(", ") : "none"}
                </span>
              </p>
            </div>

            {/* ── Grant a role ─────────────────────────────────────────── */}
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-wider text-muted-foreground">Grant a role</p>
              <div className="flex gap-2">
                <select
                  value={grantRole}
                  onChange={(e) => setGrantRole(e.target.value as "steward" | "vendor")}
                  className="h-11 rounded-xl border border-border bg-background px-3 text-sm"
                >
                  <option value="steward">Steward (per pool)</option>
                  <option value="vendor">Vendor</option>
                </select>
                {grantRole === "steward" && (
                  <input
                    value={grantScope}
                    onChange={(e) => setGrantScope(e.target.value)}
                    inputMode="numeric"
                    placeholder="Community pool ID"
                    className="flex-1 h-11 rounded-xl border border-border bg-background px-3 text-sm"
                  />
                )}
                <button
                  onClick={() => { void grant(); }}
                  disabled={granting || (grantRole === "steward" && !(Number(grantScope) > 0))}
                  style={{ touchAction: "manipulation" }}
                  className="h-11 px-4 rounded-xl bg-primary text-primary-foreground text-sm font-black disabled:opacity-50 flex items-center gap-2"
                >
                  {granting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />} Grant
                </button>
              </div>
            </div>

            {/* ── Verification ─────────────────────────────────────────── */}
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <BadgeCheck className="w-3.5 h-3.5" /> Account verification
              </p>
              <p className="text-[11px] text-muted-foreground">
                Verified means the organization&apos;s existence was checked. It never asserts 501(c)(3)
                status or tax deductibility.
              </p>
              <div className="flex gap-2">
                <select
                  value={verifyState}
                  onChange={(e) => setVerifyState(e.target.value)}
                  className="h-11 rounded-xl border border-border bg-background px-3 text-sm"
                >
                  <option value="unverified">Unverified</option>
                  <option value="pending">Pending</option>
                  <option value="verified">Verified</option>
                </select>
                <input
                  value={verifyNote}
                  onChange={(e) => setVerifyNote(e.target.value)}
                  maxLength={500}
                  placeholder="Note (optional)"
                  className="flex-1 h-11 rounded-xl border border-border bg-background px-3 text-sm"
                />
                <button
                  onClick={() => { void saveVerification(); }}
                  disabled={savingVerification}
                  style={{ touchAction: "manipulation" }}
                  className="h-11 px-4 rounded-xl bg-primary text-primary-foreground text-sm font-black disabled:opacity-50 flex items-center gap-2"
                >
                  {savingVerification ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
                </button>
              </div>
              {detail.verifications.map((v) => (
                <p key={v.id} className="text-[11px] text-muted-foreground">
                  {v.subject}: <span className="font-bold">{v.state}</span>
                  {v.verified_at ? ` · verified ${fmtDate(v.verified_at)} by admin #${v.verified_by ?? "?"}` : ""}
                  {v.note ? ` · ${v.note}` : ""}
                </p>
              ))}
            </div>

            {/* ── Role history (audit trail) ───────────────────────────── */}
            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <History className="w-3.5 h-3.5" /> Role history — kept, never deleted
              </p>
              {detail.role_history.length === 0 ? (
                <p className="text-xs text-muted-foreground">No roles have ever been granted to this account.</p>
              ) : (
                <div className="divide-y divide-border border border-border rounded-xl overflow-hidden">
                  {detail.role_history.map((row) => (
                    <div key={row.id} className="px-3 py-2 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold capitalize">
                          {row.role}
                          {row.scope_community_id ? ` · pool #${row.scope_community_id}` : ""}
                        </span>
                        {row.revoked_at ? (
                          <span className="text-muted-foreground font-bold">Revoked</span>
                        ) : (
                          <span className="text-green-400 font-bold">Active</span>
                        )}
                      </div>
                      <p className="text-muted-foreground">
                        Granted {fmtDate(row.granted_at)} by admin #{row.granted_by ?? "?"}
                        {row.revoked_at
                          ? ` · revoked ${fmtDate(row.revoked_at)} by admin #${row.revoked_by ?? "?"}`
                          : ""}
                      </p>
                      {!row.revoked_at &&
                        (armedRevokeId === row.id ? (
                          <div className="flex gap-2 pt-1">
                            <button
                              onClick={() => { void revoke(row); }}
                              disabled={revokingId === row.id}
                              style={{ touchAction: "manipulation" }}
                              className="flex-1 h-10 rounded-xl bg-destructive text-destructive-foreground text-xs font-black disabled:opacity-50 flex items-center justify-center gap-2"
                            >
                              {revokingId === row.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Confirm Revoke"}
                            </button>
                            <button
                              onClick={() => setArmedRevokeId(null)}
                              disabled={revokingId === row.id}
                              style={{ touchAction: "manipulation" }}
                              className="h-10 px-3 rounded-xl border border-border text-xs font-bold disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setArmedRevokeId(row.id)}
                            style={{ touchAction: "manipulation" }}
                            className="w-full h-10 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-xs font-black"
                          >
                            Revoke {row.role}
                          </button>
                        ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Anchor Sponsor threshold — the Configure-area card (Settings tab).
 * Anchor status is computed from settled, receipt-verified underwriting
 * on every read; this only sets the bar it is measured against.
 */
export function AdminAnchorThreshold() {
  const [thresholdDollars, setThresholdDollars] = useState<string | null>(null);
  const [defaultDollars, setDefaultDollars] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadThreshold = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authedFetch("/api/admin/anchor-settings");
      if (!res.ok) throw new Error(await errorMessage(res, "Could not load anchor settings"));
      const data = (await res.json()) as {
        anchor_threshold_cents: number;
        default_anchor_threshold_cents: number;
      };
      setThresholdDollars(String(data.anchor_threshold_cents / 100));
      setDefaultDollars(data.default_anchor_threshold_cents / 100);
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : "Could not load anchor settings",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const saveThreshold = useCallback(async () => {
    const dollars = Number(thresholdDollars);
    if (!Number.isFinite(dollars) || dollars <= 0) {
      toast({ title: "Enter a threshold above $0", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const res = await authedFetch("/api/admin/anchor-settings", {
        method: "PATCH",
        body: JSON.stringify({ anchor_threshold_cents: Math.round(dollars * 100) }),
      });
      if (!res.ok) throw new Error(await errorMessage(res, "Could not update the threshold"));
      toast({ title: `Anchor Sponsor threshold set to $${dollars.toLocaleString()}` });
      await loadThreshold();
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : "Could not update the threshold",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }, [thresholdDollars, loadThreshold]);

  return (
    <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <BadgeCheck className="w-4 h-4 text-primary" />
        <span className="text-xs font-black uppercase tracking-wider">Anchor Sponsor Threshold</span>
      </div>
      <p className="text-xs text-muted-foreground">
        A sponsor earns the Anchor Sponsor marker automatically once its settled, receipt-verified
        underwriting reaches this amount — prospects and pledges never count, and a refund that drops
        the settled total below the bar removes the marker on the next read. This sets the bar only;
        it never grants the marker to anyone.
      </p>
      {thresholdDollars === null ? (
        <button
          onClick={() => { void loadThreshold(); }}
          disabled={loading}
          style={{ touchAction: "manipulation" }}
          className="w-full h-11 rounded-xl border border-primary/40 bg-primary/10 text-primary text-sm font-black disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {loading ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading…</> : "Load Current Threshold"}
        </button>
      ) : (
        <div className="flex gap-2 items-center">
          <span className="text-sm font-black">$</span>
          <input
            value={thresholdDollars}
            onChange={(e) => setThresholdDollars(e.target.value)}
            inputMode="decimal"
            className="flex-1 h-11 rounded-xl border border-border bg-background px-3 text-sm"
          />
          <button
            onClick={() => { void saveThreshold(); }}
            disabled={saving}
            style={{ touchAction: "manipulation" }}
            className="h-11 px-4 rounded-xl bg-primary text-primary-foreground text-sm font-black disabled:opacity-50 flex items-center gap-2"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
          </button>
        </div>
      )}
      {defaultDollars !== null && (
        <p className="text-[11px] text-muted-foreground">
          Built-in default: ${defaultDollars.toLocaleString()} (the fundraising package&apos;s anchor floor).
        </p>
      )}
    </div>
  );
}
