import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { ChevronLeft, Building2, CheckCircle2, RefreshCw, UserPlus, X, Mail, DollarSign, ClipboardList, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/hooks/use-toast";
import { getToken } from "@/lib/auth";
import { useAppContext } from "@/lib/AppContext";
import { useBasics, type Translate } from "@/lib/basics";
import { useGetBusinessRequests, useGetBusinessPendingRequests, useApproveBusinessRequest } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";

const BASE = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

interface Business {
  id: number;
  legal_name: string;
  display_name: string;
  address: string | null;
  phone: string | null;
  approval_status: "pending" | "approved" | "rejected";
  created_at: string;
  member_role?: string;
  member_status?: string;
}

interface Member {
  id: number;
  user_id: number;
  role: string;
  status: string;
  invited_at: string;
  spending_cap_cents?: number | null;
  name?: string;
  email?: string;
}

function memberRoleLabel(role: string, tx: Translate): string {
  if (role === "owner") return tx("Owner");
  if (role === "staff") return tx("Staff");
  return tx("Member");
}

function memberStatusLabel(status: string, tx: Translate): string {
  if (status === "active") return tx("Active");
  if (status === "pending") return tx("Invitation pending");
  if (status === "removed") return tx("Removed");
  return tx("Status unavailable");
}

function requestStatusLabel(status: string, tx: Translate): string {
  switch (status) {
    case "pending_owner_approval": return tx("Pending owner approval");
    case "pending_payment": return tx("Pending payment");
    case "open": return tx("Open");
    case "claimed": return tx("Claimed");
    case "en_route": return tx("En route");
    case "arrived": return tx("Arrived");
    case "completed": return tx("Completed");
    case "cancelled": return tx("Cancelled");
    case "expired": return tx("Expired");
    default: return tx("Status unavailable");
  }
}

// ── Invite Modal ───────────────────────────────────────────────────────────────
function InviteModal({ businessId, onClose, onInvited }: { businessId: number; onClose: () => void; onInvited: () => void }) {
  const tx = useBasics();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"staff" | "owner">("staff");
  const [saving, setSaving] = useState(false);

  const send = async () => {
    if (!email.trim()) return;
    setSaving(true);
    try {
      const res = await fetch(`${BASE}/api/businesses/${businessId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
        body: JSON.stringify({ email: email.trim(), role }),
      });
      if (!res.ok) throw new Error("Could not send invitation");
      const roleLabel = role === "owner" ? tx("Co-owner") : tx("Staff");
      toast({
        title: tx("Invitation sent ✅"),
        description: tx("{{email}} was invited as {{role}}.", { email: email.trim(), role: roleLabel }),
      });
      onInvited();
      onClose();
    } catch {
      toast({ title: tx("Invitation failed"), description: tx("Could not send the invitation. Please try again."), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="bg-card border border-border rounded-2xl w-full max-w-sm p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-primary" /> {tx("Invite staff")}
          </div>
          <button onClick={onClose} aria-label={tx("Close invitation dialog")} data-testid="business-invite-close" className="min-h-11 min-w-11 rounded-full p-1 hover:bg-muted">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="business-invite-email" className="text-xs uppercase tracking-wider text-muted-foreground font-medium block mb-1">{tx("Email address")}</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                id="business-invite-email"
                data-testid="business-invite-email"
                type="email"
                placeholder={tx("colleague@example.com")}
                value={email}
                onChange={e => setEmail(e.target.value)}
                className="pl-9 bg-card border-border"
                onKeyDown={e => e.key === "Enter" && send()}
              />
            </div>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted-foreground font-medium block mb-1">{tx("Role")}</div>
            <div className="flex gap-2" role="group" aria-label={tx("Invitation role")}>
              {(["staff", "owner"] as const).map(r => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRole(r)}
                  aria-pressed={role === r}
                  data-testid={`business-invite-role-${r}`}
                  className={`flex-1 min-h-11 py-2 rounded-xl text-xs font-black uppercase border-2 transition-all ${
                    role === r ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground"
                  }`}
                >
                  {r === "owner" ? tx("Co-owner") : tx("Staff")}
                </button>
              ))}
            </div>
            <p className="text-[10px] text-muted-foreground mt-1">
              {role === "owner"
                ? tx("Can post requests and invite other members")
                : tx("Can post requests on behalf of this business")}
            </p>
          </div>
        </div>

        <Button data-testid="business-invite-send" onClick={send} disabled={saving || !email.trim()} className="w-full font-black uppercase tracking-wider">
          {saving ? <RefreshCw className="w-4 h-4 animate-spin mr-2" /> : null}
          {tx("Send invitation")}
        </Button>
      </div>
    </div>
  );
}

// ── Spending Cap Editor ────────────────────────────────────────────────────────
function CapEditor({ businessId, member, onSaved }: { businessId: number; member: Member; onSaved: () => void }) {
  const tx = useBasics();
  const [cap, setCap] = useState(member.spending_cap_cents === undefined || member.spending_cap_cents === null ? "" : String(member.spending_cap_cents / 100));
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();

  const save = async () => {
    const dollars = cap.trim() === "" ? 0 : parseFloat(cap);
    if (Number.isNaN(dollars) || dollars < 0) {
      toast({ title: tx("Invalid amount"), description: tx("Enter a dollar amount of zero or more."), variant: "destructive" });
      return;
    }
    const cents = Math.round(dollars * 100);
    setSaving(true);
    try {
      const res = await fetch(`${BASE}/api/businesses/${businessId}/members/${member.user_id}/cap`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
        body: JSON.stringify({ spending_cap_cents: cents }),
      });
      if (!res.ok) throw new Error("Could not update spending cap");
      await queryClient.invalidateQueries({ queryKey: [`/api/businesses/${businessId}/members`] });
      onSaved();
      toast({
        title: tx("Spending cap updated"),
        description: tx("Spending cap set to ${{amount}}", { amount: dollars.toFixed(2) }),
      });
    } catch {
      toast({ title: tx("Could not update spending cap"), description: tx("Please try again."), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-2 mt-2">
      <div className="relative flex-1">
        <DollarSign className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
        <Input
          data-testid={`business-member-cap-${member.user_id}`}
          aria-label={tx("Spending cap")}
          type="number"
          min={0}
          step={0.01}
          value={cap}
          onChange={e => setCap(e.target.value)}
          placeholder={tx("No cap")}
          className="pl-7 h-11 text-xs bg-card border-border"
        />
      </div>
      <Button data-testid={`business-member-cap-save-${member.user_id}`} size="sm" disabled={saving} onClick={save} className="min-h-11 text-xs font-black uppercase">
        {saving ? <RefreshCw className="w-3 h-3 animate-spin" /> : tx("Set")}
      </Button>
    </div>
  );
}

// A failed load must never render as an empty list (or, for /businesses/mine,
// as the application form): the user would act on state that is not real.
function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  const tx = useBasics();
  return (
    <div role="alert" className="text-center py-4 space-y-3">
      <div className="text-xs text-muted-foreground">{message}</div>
      <Button data-testid="business-load-retry" variant="outline" onClick={onRetry} className="min-h-11 text-xs font-black uppercase">
        <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> {tx("Try again")}
      </Button>
    </div>
  );
}

// ── Member List ────────────────────────────────────────────────────────────────
function MemberList({ businessId, isOwner }: { businessId: number; isOwner: boolean }) {
  const tx = useBasics();
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [showInvite, setShowInvite] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setLoadFailed(false);
    fetch(`${BASE}/api/businesses/${businessId}/members`, { headers: (getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) })
      .then(r => { if (!r.ok) throw new Error("Failed to load members"); return r.json(); })
      .then((data: Member[]) => {
        if (!Array.isArray(data)) throw new Error("Failed to load members");
        setMembers(data);
        setLoading(false);
      })
      .catch(() => { setLoadFailed(true); setLoading(false); });
  }, [businessId]);

  useEffect(() => { load(); }, [load]);

  // NOTE: DELETE /businesses/:id/members/:memberId expects :memberId to be the
  // target member's USER id (not the membership row id). Always pass m.user_id here.
  const remove = async (userId: number) => {
    try {
      const res = await fetch(`${BASE}/api/businesses/${businessId}/members/${userId}`, {
        method: "DELETE",
        headers: (getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      });
      if (!res.ok) throw new Error("Failed");
      setMembers(prev => prev.filter(m => m.user_id !== userId));
      toast({ title: tx("Member removed") });
    } catch {
      toast({ title: tx("Could not remove the team member. Please try again."), variant: "destructive" });
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">{tx("Team members")}</div>
        {isOwner && (
          <button
            onClick={() => setShowInvite(true)}
            data-testid="business-team-invite"
            className="flex min-h-11 items-center gap-1.5 text-xs font-black text-primary bg-primary/10 border border-primary/30 rounded-full px-3 py-1"
          >
            <UserPlus className="w-3 h-3" /> {tx("Invite")}
          </button>
        )}
      </div>

      {loading ? (
        <div role="status" aria-live="polite" className="flex items-center gap-2 text-muted-foreground text-sm py-4 justify-center">
          <RefreshCw className="w-4 h-4 animate-spin" /> {tx("Loading…")}
        </div>
      ) : loadFailed ? (
        <LoadFailed message={tx("Couldn't load your team members. Your team is unchanged.")} onRetry={load} />
      ) : members.length === 0 ? (
        <div data-testid="business-team-empty" className="text-xs text-muted-foreground text-center py-4">{tx("No team members yet")}</div>
      ) : (
        <div className="space-y-2">
          {members.map(m => (
            <div key={m.id} data-testid={`business-member-${m.user_id}`} className="bg-card border border-border rounded-xl p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-bold truncate">{m.name ?? tx("User #{{id}}", { id: m.user_id })}</div>
                  <div className="text-[10px] text-muted-foreground truncate">{m.email ?? ""}</div>
                  <div className="flex gap-1.5 mt-0.5">
                    <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full ${
                      m.role === "owner" ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"
                    }`}>{memberRoleLabel(m.role, tx)}</span>
                    <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full ${
                      m.status === "active" ? "bg-green-500/20 text-green-600" : "bg-yellow-500/20 text-yellow-600"
                    }`}>{memberStatusLabel(m.status, tx)}</span>
                  </div>
                </div>
                {isOwner && m.role !== "owner" && (
                  <button
                    onClick={() => remove(m.user_id)}
                    data-testid={`business-member-remove-${m.user_id}`}
                    aria-label={tx("Remove {{name}} from the team", { name: m.name ?? tx("User #{{id}}", { id: m.user_id }) })}
                    className="shrink-0 min-h-11 min-w-11 flex items-center justify-center rounded-lg border border-destructive/30 bg-destructive/10 text-destructive"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {isOwner && m.role === "staff" && m.status === "active" && (
                <CapEditor businessId={businessId} member={m} onSaved={load} />
              )}
            </div>
          ))}
        </div>
      )}

      {showInvite && (
        <InviteModal
          businessId={businessId}
          onClose={() => setShowInvite(false)}
          onInvited={load}
        />
      )}
    </div>
  );
}

// ── Business Requests Dashboard ────────────────────────────────────────────────
function BusinessRequestsDashboard({ businessId, isOwner: _isOwner }: { businessId: number; isOwner: boolean }) {
  const tx = useBasics();
  const { data: requests, isLoading, isError, refetch } = useGetBusinessRequests(businessId);
  const total = (requests ?? []).reduce((sum, r) => sum + (r.pay_it_forward_amount ?? 0), 0);

  return (
    <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-xs font-black uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
          <ClipboardList className="w-3.5 h-3.5" /> {tx("Request spend")}
        </div>
        <div className="text-xs font-black text-primary">${total.toFixed(2)}</div>
      </div>
      {isLoading ? (
        <div role="status" aria-live="polite" className="flex items-center gap-2 text-muted-foreground text-sm py-4 justify-center">
          <RefreshCw className="w-4 h-4 animate-spin" /> {tx("Loading…")}
        </div>
      ) : isError ? (
        <LoadFailed message={tx("Couldn't load business requests.")} onRetry={() => void refetch()} />
      ) : (requests ?? []).length === 0 ? (
        <div data-testid="business-requests-empty" className="text-xs text-muted-foreground text-center py-4">{tx("No business requests yet")}</div>
      ) : (
        <div className="space-y-2 max-h-64 overflow-y-auto">
          {(requests ?? []).map(r => (
            <div key={r.id} data-testid={`business-request-${r.id}`} className="border border-border rounded-xl p-2.5 text-sm">
              <div className="font-bold truncate">{r.title}</div>
              <div className="flex items-center justify-between mt-1">
                <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full ${
                  r.status === "completed" ? "bg-green-500/20 text-green-600" :
                  r.status === "cancelled" ? "bg-destructive/20 text-destructive" :
                  r.status === "pending_owner_approval" ? "bg-yellow-500/20 text-yellow-600" :
                  "bg-blue-500/20 text-blue-500"
                }`}>{requestStatusLabel(r.status, tx)}</span>
                <span className="text-[10px] text-muted-foreground">${(r.pay_it_forward_amount ?? 0).toFixed(2)}</span>
              </div>
              <div className="text-[10px] text-muted-foreground mt-0.5">
                {tx("Posted by {{name}}", { name: r.requester_name ?? tx("User #{{id}}", { id: r.requester_id }) })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Pending Approval Queue ─────────────────────────────────────────────────────
function PendingApprovalQueue({ businessId }: { businessId: number }) {
  const tx = useBasics();
  const { data: pending, isLoading, isError, refetch } = useGetBusinessPendingRequests(businessId);
  const { mutate: decide, isPending } = useApproveBusinessRequest();

  const act = (requestId: number, action: "approve" | "reject") => {
    decide({ id: businessId, requestId, data: { action } }, {
      onSuccess: () => {
        toast({ title: action === "approve" ? tx("Request approved") : tx("Request rejected") });
        refetch();
      },
      onError: () => toast({ title: tx("Action failed"), description: tx("Could not update the request. Please try again."), variant: "destructive" }),
    });
  };

  return (
    <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
      <div className="text-xs font-black uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
        <Clock className="w-3.5 h-3.5" /> {tx("Pending owner approval")}
      </div>
      {isLoading ? (
        <div role="status" aria-live="polite" className="flex items-center gap-2 text-muted-foreground text-sm py-4 justify-center">
          <RefreshCw className="w-4 h-4 animate-spin" /> {tx("Loading…")}
        </div>
      ) : isError ? (
        <LoadFailed message={tx("Couldn't load pending requests. Nothing was approved or rejected.")} onRetry={() => void refetch()} />
      ) : (pending ?? []).length === 0 ? (
        <div data-testid="business-pending-empty" className="text-xs text-muted-foreground text-center py-4">{tx("No pending requests")}</div>
      ) : (
        <div className="space-y-2">
          {(pending ?? []).map(r => (
            <div key={r.id} data-testid={`business-pending-request-${r.id}`} className="border border-border rounded-xl p-3 space-y-2">
              <div className="text-sm font-bold">{r.title}</div>
              <div className="text-[10px] text-muted-foreground">
                {tx("Posted by {{name}}", { name: r.requester_name ?? tx("User #{{id}}", { id: r.requester_id }) })} • ${(r.pay_it_forward_amount ?? 0).toFixed(2)}
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={isPending}
                  onClick={() => act(r.id, "approve")}
                  data-testid={`business-request-approve-${r.id}`}
                  className="min-h-11 flex-1 text-xs font-black uppercase"
                >
                  {tx("Approve")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isPending}
                  onClick={() => act(r.id, "reject")}
                  data-testid={`business-request-reject-${r.id}`}
                  className="min-h-11 flex-1 text-xs font-black uppercase border-destructive text-destructive"
                >
                  {tx("Reject")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────────
export default function BusinessApplyScreen() {
  const [, setLocation] = useLocation();
  const { currentUser } = useAppContext();
  const tx = useBasics();

  // Application form state
  const [legalName, setLegalName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);

  // After submit: my businesses
  const [myBusiness, setMyBusiness] = useState<Business | null>(null);
  const [loadingBusiness, setLoadingBusiness] = useState(true);
  const [businessLoadFailed, setBusinessLoadFailed] = useState(false);

  // Fetch existing business on mount. A failed load must not fall through
  // to the application form: an existing owner could submit a duplicate.
  const loadBusiness = useCallback(() => {
    if (!currentUser) { setLoadingBusiness(false); return; }
    setLoadingBusiness(true);
    setBusinessLoadFailed(false);
    fetch(`${BASE}/api/businesses/mine`, { headers: (getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) })
      .then(r => { if (!r.ok) throw new Error("Failed to load your business"); return r.json(); })
      .then((data: Business[]) => {
        if (!Array.isArray(data)) throw new Error("Failed to load your business");
        if (data.length > 0) {
          // Show the first (most recently created) business
          setMyBusiness(data[0]);
        }
        setLoadingBusiness(false);
      })
      .catch(() => { setBusinessLoadFailed(true); setLoadingBusiness(false); });
  }, [currentUser]);

  useEffect(() => { loadBusiness(); }, [loadBusiness]);

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!legalName.trim() || !displayName.trim()) {
      toast({ title: tx("Enter both the legal name and display name."), variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`${BASE}/api/businesses`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
        body: JSON.stringify({
          legal_name: legalName.trim(),
          display_name: displayName.trim(),
          address: address.trim() || undefined,
          phone: phone.trim() || undefined,
        }),
      });
      const data = await res.json() as Business & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Application failed");
      setMyBusiness(data);
      toast({
        title: tx("Application submitted! ✅"),
        description: tx("An admin will review your business within 1–2 business days."),
      });
    } catch {
      toast({ title: tx("Application failed"), description: tx("Could not submit the application. Please try again."), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (!currentUser && !loadingBusiness) {
    return (
      <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center gap-4 px-6 text-center">
        <Building2 className="w-12 h-12 text-muted-foreground" />
        <p className="text-muted-foreground text-sm">{tx("Please sign in to manage your business account.")}</p>
      <Button data-testid="business-sign-in" className="min-h-11" onClick={() => setLocation("/login")}>{tx("Sign in")}</Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-card border-b border-border px-4 pb-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] flex items-center gap-3">
        <Button data-testid="business-back-to-profile" variant="ghost" size="icon" aria-label={tx("Back to profile")} onClick={() => setLocation("/profile")} className="min-h-11 min-w-11 rounded-full">
          <ChevronLeft className="w-6 h-6" />
        </Button>
        <div>
          <h1 className="text-xl font-bold uppercase tracking-widest">{tx("Business account")}</h1>
          <p className="text-xs text-muted-foreground">{tx("Post requests on behalf of your organization")}</p>
        </div>
      </div>

      <div className="flex-1 p-5 max-w-md mx-auto w-full space-y-6">
        {loadingBusiness ? (
          <div role="status" aria-live="polite" className="flex items-center justify-center py-16 gap-2 text-muted-foreground">
            <RefreshCw className="w-5 h-5 animate-spin" />
            <span className="text-sm">{tx("Loading…")}</span>
          </div>
        ) : businessLoadFailed ? (
          <div className="bg-card border border-border rounded-2xl p-4">
            <LoadFailed
              message={tx("Couldn't load your business account. If you already applied, your application is unchanged — please try again before submitting a new one.")}
              onRetry={loadBusiness}
            />
          </div>
        ) : myBusiness ? (
          /* ── Existing business dashboard ─────────────────────────────────── */
          <div className="space-y-5">
            {/* Status banner */}
            <div role="status" aria-live="polite" data-testid="business-approval-status" className={`rounded-2xl p-4 border ${
              myBusiness.approval_status === "approved"
                ? "bg-green-500/10 border-green-500/30"
                : myBusiness.approval_status === "rejected"
                ? "bg-destructive/10 border-destructive/30"
                : "bg-yellow-500/10 border-yellow-500/30"
            }`}>
              <div className="flex items-center gap-3">
                {myBusiness.approval_status === "approved" ? (
                  <CheckCircle2 className="w-6 h-6 text-green-500 shrink-0" />
                ) : (
                  <Building2 className={`w-6 h-6 shrink-0 ${myBusiness.approval_status === "rejected" ? "text-destructive" : "text-yellow-500"}`} />
                )}
                <div>
                  <div className="font-black text-sm">{myBusiness.display_name}</div>
                  <div className="text-[10px] uppercase tracking-wider font-bold mt-0.5">
                    {myBusiness.approval_status === "approved"
                      ? tx("✅ Approved — you can post business requests")
                      : myBusiness.approval_status === "rejected"
                      ? tx("❌ Application rejected — contact support")
                      : tx("⏳ Pending admin review (1–2 business days)")}
                  </div>
                </div>
              </div>
            </div>

            {/* Business details */}
            <div className="bg-card border border-border rounded-2xl p-4 space-y-2">
              <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">{tx("Business details")}</div>
              <div className="space-y-1.5 text-sm">
                <div><span className="text-muted-foreground text-xs">{tx("Legal name:")}</span> {myBusiness.legal_name}</div>
                {myBusiness.address && <div><span className="text-muted-foreground text-xs">{tx("Address:")}</span> {myBusiness.address}</div>}
                {myBusiness.phone && <div><span className="text-muted-foreground text-xs">{tx("Phone:")}</span> {myBusiness.phone}</div>}
              </div>
            </div>

            {/* Owner dashboard: spend overview + pending approval queue */}
            {myBusiness.approval_status === "approved" && myBusiness.member_role === "owner" && (
              <>
                <BusinessRequestsDashboard businessId={myBusiness.id} isOwner={true} />
                <PendingApprovalQueue businessId={myBusiness.id} />
              </>
            )}

            {/* Member dashboard: read-only spend overview */}
            {myBusiness.approval_status === "approved" && myBusiness.member_role !== "owner" && (
              <BusinessRequestsDashboard businessId={myBusiness.id} isOwner={false} />
            )}

            {/* Staff invite + cap controls (only for owners of approved businesses) */}
            {myBusiness.approval_status === "approved" && myBusiness.member_role === "owner" && (
              <div className="bg-card border border-border rounded-2xl p-4">
                <MemberList businessId={myBusiness.id} isOwner={true} />
              </div>
            )}

            {/* Member list read-only for non-owners */}
            {myBusiness.approval_status === "approved" && myBusiness.member_role !== "owner" && (
              <div className="bg-card border border-border rounded-2xl p-4">
                <MemberList businessId={myBusiness.id} isOwner={false} />
              </div>
            )}
          </div>
        ) : (
          /* ── Application form ───────────────────────────────────────────── */
          <form onSubmit={handleApply} className="space-y-5">
            <div className="bg-blue-500/10 border border-blue-500/30 rounded-2xl p-4 flex items-start gap-3">
              <Building2 className="w-5 h-5 text-blue-500 shrink-0 mt-0.5" />
              <div className="text-xs text-blue-600">
                <div className="font-black mb-0.5">{tx("How business accounts work")}</div>
                {tx("Submit your application below. An admin reviews it within 1–2 business days. Once approved, your team can post requests on behalf of your organization — Pay It Forward is disabled for business requests.")}
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label htmlFor="business-legal-name" className="text-xs uppercase tracking-wider text-muted-foreground font-medium block mb-1.5">
                  {tx("Legal business name")} <span className="text-destructive">*</span>
                </label>
                <Input
                  id="business-legal-name"
                  data-testid="business-legal-name"
                  value={legalName}
                  onChange={e => setLegalName(e.target.value)}
                  placeholder={tx("e.g. Fort Worth Community Catering LLC")}
                  className="bg-card border-border"
                  required
                />
              </div>

              <div>
                <label htmlFor="business-display-name" className="text-xs uppercase tracking-wider text-muted-foreground font-medium block mb-1.5">
                  {tx("Display name")} <span className="text-destructive">*</span>
                </label>
                <Input
                  id="business-display-name"
                  data-testid="business-display-name"
                  value={displayName}
                  onChange={e => setDisplayName(e.target.value)}
                  placeholder={tx("e.g. FW Community Catering")}
                  className="bg-card border-border"
                  required
                />
                <p className="text-[10px] text-muted-foreground mt-1">{tx("This is shown publicly when your business posts a request.")}</p>
              </div>

              <div>
                <label htmlFor="business-address" className="text-xs uppercase tracking-wider text-muted-foreground font-medium block mb-1.5">{tx("Business address")}</label>
                <Input
                  id="business-address"
                  data-testid="business-address"
                  value={address}
                  onChange={e => setAddress(e.target.value)}
                  placeholder={tx("123 Main St, Fort Worth, TX 76102")}
                  className="bg-card border-border"
                />
              </div>

              <div>
                <label htmlFor="business-phone" className="text-xs uppercase tracking-wider text-muted-foreground font-medium block mb-1.5">{tx("Phone number")}</label>
                <Input
                  id="business-phone"
                  data-testid="business-phone"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  placeholder="(817) 555-0100"
                  type="tel"
                  className="bg-card border-border"
                />
              </div>
            </div>

            <Button
              data-testid="business-application-submit"
              type="submit"
              disabled={saving || !legalName.trim() || !displayName.trim()}
              aria-busy={saving}
              className="w-full h-12 font-black uppercase tracking-wider"
            >
              {saving ? <RefreshCw className="w-4 h-4 animate-spin mr-2" /> : <Building2 className="w-4 h-4 mr-2" />}
              {saving ? tx("Submitting…") : tx("Submit application")}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
