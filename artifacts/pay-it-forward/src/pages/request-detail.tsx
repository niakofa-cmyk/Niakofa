import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

import { useEffect, useRef, useState } from "react";
import { useRoute, useLocation } from "wouter";
import { ChevronLeft, MapPin, Clock, DollarSign, Heart, Gift, AlertTriangle, Share2, Users, CheckCircle2, Navigation2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import { useGetRequest, useClaimRequest, getGetRequestQueryKey, getGetRequestsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAppContext } from "@/lib/AppContext";
import { toast } from "@/hooks/use-toast";
import { isSensitiveCategory, getRequesterTier, REQUESTER_TIER_LABEL, REQUESTER_TIER_EMOJI } from "@workspace/trust-tiers";
import { TipModal } from "@/components/TipModal";
import { StripePaymentModal, isStripeConfigured } from "@/components/StripePaymentModal";
import { authHeaders } from "@/lib/auth";
import { newOperationKey } from "@/lib/retryableMutation";
import { RequestLifecycleTimeline } from "@/components/RequestLifecycleTimeline";

const URGENCY_CONFIG = {
  emergency: { label: "Emergency", color: "text-destructive", bg: "bg-destructive/10", border: "border-destructive/30", icon: AlertTriangle },
  high: { label: "High", color: "text-orange-400", bg: "bg-orange-500/10", border: "border-orange-500/30", icon: AlertTriangle },
  medium: { label: "Medium", color: "text-yellow-400", bg: "bg-yellow-500/10", border: "border-yellow-500/30", icon: Clock },
  low: { label: "Low", color: "text-primary", bg: "bg-primary/10", border: "border-primary/30", icon: Clock },
};

const STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  open: { label: "Open — Needs Help", color: "text-green-400" },
  claimed: { label: "Helper Matched", color: "text-primary" },
  en_route: { label: "Helper En Route", color: "text-yellow-400" },
  arrived: { label: "Helper Arrived", color: "text-green-400" },
  completed: { label: "Completed", color: "text-muted-foreground" },
  pending_payment: { label: "Payment Needed — Not Live Yet", color: "text-yellow-400" },
  pending_owner_approval: { label: "Pending Owner Approval", color: "text-yellow-400" },
  cancelled: { label: "Cancelled", color: "text-muted-foreground" },
};

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function RequestDetailScreen() {
  const [, params] = useRoute("/request/:id/view");
  const [, setLocation] = useLocation();
  const { currentUser, helperModeActive, setHelperModeActive } = useAppContext();
  const queryClient = useQueryClient();
  const requestId = parseInt(params?.id || "0", 10);

  const { data: request, isLoading } = useGetRequest(requestId, {
    query: { enabled: !!requestId, queryKey: getGetRequestQueryKey(requestId), refetchInterval: 15000 }
  });

  const [showTip, setShowTip] = useState(false);
  const [pendingPayment, setPendingPayment] = useState<{ clientSecret: string; amount: number } | null>(null);
  const [creatingPaymentIntent, setCreatingPaymentIntent] = useState(false);
  const claimOperationKey = useRef(newOperationKey("claim-request", requestId));
  const claimMutation = useClaimRequest({
    request: { headers: { "Idempotency-Key": claimOperationKey.current } },
  });


  // Pay Now hold: a request whose checkout was abandoned stays
  // pending_payment (hidden from helpers) with no other way back to the
  // payment step — the wallet only handles scheduled payments. Re-asking
  // the server for the PaymentIntent is safe: its idempotency key is
  // one-per-request-per-payer, so this resumes the same intent.
  const handleResumePayment = async () => {
    if (!currentUser || !request) return;
    const amount = request.pay_it_forward_amount;
    if (!amount || amount <= 0) {
      toast({ title: "Payment amount missing", description: "Please contact support so we can fix this request.", variant: "destructive" });
      return;
    }
    if (!isStripeConfigured()) {
      toast({ title: "Stripe not configured", description: "Ask the admin to add the Stripe API key to enable real payments.", variant: "destructive" });
      return;
    }
    setCreatingPaymentIntent(true);
    try {
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/stripe/payment-intent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ requestId: request.id, amount, requesterId: currentUser.id }),
      });
      if (res.ok) {
        const { clientSecret } = await res.json() as { clientSecret: string };
        setPendingPayment({ clientSecret, amount });
      } else {
        const err = await res.json().catch(() => ({})) as { error?: string; setup?: string };
        toast({
          title: res.status === 503 ? "Stripe not configured" : "Could not create payment",
          description: err.setup ?? err.error ?? "Please try again.",
          variant: "destructive",
        });
      }
    } catch {
      toast({ title: "Network error — payment not started", description: "Your request stays hidden until payment is confirmed.", variant: "destructive" });
    } finally {
      setCreatingPaymentIntent(false);
    }
  };

  // Emergency Pay Now requests go live before checkout; ask the server whether
  // payment is still owed so a skipped checkout can be resumed.
  const [paymentDue, setPaymentDue] = useState(false);
  const mayOwePayment =
    !!currentUser && !!request && request.requester_id === currentUser.id &&
    request.payment_type === "immediate" && (request.pay_it_forward_amount ?? 0) > 0 &&
    request.urgency === "emergency";
  useEffect(() => {
    if (!mayOwePayment) { setPaymentDue(false); return; }
    let cancelled = false;
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    fetch(`${base}/api/stripe/payment-due/${requestId}`, { headers: authHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { due?: boolean } | null) => { if (!cancelled) setPaymentDue(!!data?.due); })
      .catch(reportClientSideEffectFailure("pages.request-detail.payment-due"));
    return () => { cancelled = true; };
  }, [mayOwePayment, requestId, request?.status, pendingPayment]);

  const handleShare = async () => {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title: request?.title ?? "Help Request", url }).catch(reportClientSideEffectFailure("pages.request-detail.share"));
    } else {
      try {
        await navigator.clipboard.writeText(url);
        toast({ title: "Link copied!" });
      } catch (error: unknown) {
        reportClientSideEffectFailure("pages.request-detail.clipboard")(error);
        toast({ title: "Couldn't copy the link", description: "Please try again or share it another way.", variant: "destructive" });
      }
    }
  };

  const handleClaim = () => {
    if (!currentUser) { setLocation("/login"); return; }
    if (!request) return;
    // Claiming is the explicit "I'm helping now" action. Approved helpers
    // who were offline go online as part of it — previously the Accept
    // button was hidden entirely while helper mode was off, and the only
    // toggle lived in Profile (the map top-bar switch only renders once
    // already online), so an open request showed no claim path at all.
    if (!helperModeActive && currentUser.helper_status === "approved") {
      setHelperModeActive(true);
    }
    claimMutation.mutate(
      { id: requestId, data: { helper_id: currentUser.id } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetRequestQueryKey(requestId) });
          queryClient.invalidateQueries({ queryKey: getGetRequestsQueryKey() });
          setLocation(`/request/${requestId}`);
        },
        onError: (err: unknown) => {
          const apiErr = err as { status?: number; data?: { error?: string; sensitive_category?: string } | null };
          const isSensitiveBlock = apiErr.status === 403 && apiErr.data?.sensitive_category;
          toast({
            title: isSensitiveBlock
              ? "🛡️ Verified Helper Required"
              : "Failed to claim request",
            description: apiErr.data?.error ?? "Please try again.",
            variant: "destructive",
          });
        },
      }
    );
  };

  if (isLoading) {
    return (
      <div className="min-h-[100dvh] bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!request) {
    return (
      <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center gap-3 px-6">
        <MapPin className="w-12 h-12 text-muted-foreground" />
        <p className="font-bold">Request not found</p>
        <Button variant="outline" onClick={() => setLocation("/")}>Back to map</Button>
      </div>
    );
  }

  const urgency = URGENCY_CONFIG[request.urgency as keyof typeof URGENCY_CONFIG] ?? URGENCY_CONFIG.medium;
  const status = STATUS_CONFIG[request.status] ?? { label: request.status, color: "text-muted-foreground" };
  const UrgencyIcon = urgency.icon;
  const isOpen = request.status === "open";
  const isRequester = currentUser?.id === request.requester_id;
  const isHelper = currentUser?.id === request.helper_id;

  return (
    <div className="min-h-[100dvh] bg-background">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3 flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => setLocation("/")} className="rounded-full shrink-0">
          <ChevronLeft className="w-5 h-5" />
        </Button>
        <span className="font-black text-base truncate flex-1">Request Detail</span>
        <button onClick={handleShare} className="p-2 rounded-full active:bg-muted transition-colors">
          <Share2 className="w-4 h-4 text-muted-foreground" />
        </button>
      </div>

      <div className="px-4 pt-5 pb-[calc(2rem+env(safe-area-inset-bottom,0px))] space-y-4 max-w-lg mx-auto">
        {/* Title + urgency */}
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full w-fit border ${urgency.bg} ${urgency.border} mb-3`}>
            <UrgencyIcon className={`w-3.5 h-3.5 ${urgency.color}`} />
            <span className={`text-xs font-black uppercase tracking-wider ${urgency.color}`}>{urgency.label} Priority</span>
          </div>
          <h1 className="text-2xl font-black leading-tight">{request.title}</h1>
          {request.description && (
            <p className="text-sm text-muted-foreground mt-2 leading-relaxed">{request.description}</p>
          )}
        </motion.div>

        {/* Status card */}
        <div className="bg-card border border-border rounded-2xl p-4 flex items-center gap-3">
          <div className={`w-10 h-10 rounded-full flex items-center justify-center ${
            isOpen ? "bg-green-500/10" : "bg-primary/10"
          }`}>
            {isOpen ? <Users className="w-5 h-5 text-green-400" /> : <CheckCircle2 className="w-5 h-5 text-primary" />}
          </div>
          <div>
            <div className={`font-black text-sm ${status.color}`}>{status.label}</div>
            <div className="text-xs text-muted-foreground">Posted {fmtDate(request.created_at)}</div>
          </div>
        </div>
        <RequestLifecycleTimeline status={request.status} />

        {/* Details grid */}
        {isSensitiveCategory(request.category) && (
          <div className="flex items-start gap-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4">
            <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-amber-400">Verified Helper Required</p>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                This request involves care for a vulnerable person. Only Verified Helpers who have completed identity verification or passed a background check can claim it.
              </p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="bg-card border border-border rounded-2xl p-3">
            <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Category</div>
            <div className="font-black text-sm capitalize flex items-center gap-1.5">
              {request.category.replace(/_/g, " ")}
              {isSensitiveCategory(request.category) && <ShieldCheck className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
            </div>
          </div>
          <div className="bg-card border border-border rounded-2xl p-3">
            <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Payment</div>
            <div className="flex items-center gap-1.5">
              {request.payment_type === "immediate" && <DollarSign className="w-3.5 h-3.5 text-green-400" />}
              {request.payment_type === "pay_it_forward" && <Heart className="w-3.5 h-3.5 text-primary" />}
              {request.payment_type === "goodwill" && <Gift className="w-3.5 h-3.5 text-purple-400" />}
              <span className="font-black text-sm capitalize">
                {request.payment_type === "pay_it_forward" ? "Pay It Forward" :
                 request.payment_type === "immediate"
                   ? `$${request.pay_it_forward_amount?.toFixed(2) ?? "??"}`
                   : "Goodwill"}
              </span>
            </div>
          </div>
          {request.neighborhood && (
            <div className="bg-card border border-border rounded-2xl p-3 col-span-2">
              <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Location</div>
              <div className="flex items-center gap-1.5 font-black text-sm">
                <MapPin className="w-3.5 h-3.5 text-primary" />
                {request.neighborhood}
              </div>
            </div>
          )}
          {request.helper_name && (
            <div className="bg-card border border-border rounded-2xl p-3 col-span-2">
              <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">Helper</div>
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-full bg-green-500/20 border border-green-400/40 flex items-center justify-center text-xs font-black text-green-400">
                  {request.helper_name[0]}
                </div>
                <span className="font-black text-sm">{request.helper_name}</span>
              </div>
            </div>
          )}
        </div>

        {/* Requester info */}
        {request.requester_name && (
          <div className="bg-card border border-border rounded-2xl p-4 flex items-center gap-3">
            <div className="w-10 h-10 rounded-full overflow-hidden bg-muted border border-border shrink-0">
              {(request as typeof request & { requester_avatar?: string | null }).requester_avatar
                ? <img src={(request as typeof request & { requester_avatar?: string | null }).requester_avatar!} alt="" className="w-full h-full object-cover" />
                : <div className="w-full h-full flex items-center justify-center font-bold text-sm">{request.requester_name[0]}</div>
              }
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Posted by</div>
              <div className="font-black text-sm">{request.requester_name}</div>
              {/* Requester reputation tier — based on goodwill_score (pledge-fulfillment track) */}
              {(() => {
                const gs = (request as typeof request & { requester_goodwill_score?: number }).requester_goodwill_score;
                if (gs == null) return null;
                const tier = getRequesterTier(gs);
                return (
                  <div className="flex items-center gap-1 mt-0.5">
                    <span className="text-[10px]">{REQUESTER_TIER_EMOJI[tier]}</span>
                    <span className="text-[10px] text-muted-foreground font-medium">{REQUESTER_TIER_LABEL[tier]}</span>
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* Action buttons */}
        <div className="space-y-2 pt-2">
          {isOpen && currentUser && !isRequester && (
            <>
              <Button
                className="w-full h-12 font-black gap-2"
                onClick={handleClaim}
                disabled={claimMutation.isPending}
              >
                <Navigation2 className="w-4 h-4" />
                {claimMutation.isPending
                  ? "Claiming…"
                  : !helperModeActive && currentUser.helper_status === "approved"
                    ? "Go Online & Accept This Request"
                    : "Accept This Request"}
              </Button>
              {!helperModeActive && currentUser.helper_status !== "approved" && (
                <p className="text-xs text-muted-foreground text-center">
                  {currentUser.helper_status === "pending"
                    ? "Your helper application is under review — you can still accept this request."
                    : "You can accept this request now. Apply as a helper in your Profile to go online and receive nearby requests."}
                </p>
              )}
            </>
          )}
          {isRequester && request.status === "pending_payment" && (
            <>
              <p className="text-xs text-muted-foreground text-center leading-relaxed">
                Helpers can't see this request yet. Complete your payment and it goes live right away — your helper is paid when the work is done.
              </p>
              <Button
                className="w-full h-12 font-black gap-2"
                onClick={handleResumePayment}
                disabled={creatingPaymentIntent}
              >
                <DollarSign className="w-4 h-4" />
                {creatingPaymentIntent
                  ? "Opening secure checkout…"
                  : `Complete Payment${request.pay_it_forward_amount ? ` — $${request.pay_it_forward_amount.toFixed(2)}` : ""} to Go Live`}
              </Button>
            </>
          )}
          {paymentDue && (
            <Button
              className="w-full h-12 font-black gap-2"
              onClick={handleResumePayment}
              disabled={creatingPaymentIntent}
            >
              <DollarSign className="w-4 h-4" />
              {creatingPaymentIntent
                ? "Opening secure checkout…"
                : `Complete Payment — $${(request.pay_it_forward_amount ?? 0).toFixed(2)}`}
            </Button>
          )}
          {/* Requester: always show track button once a helper is assigned */}
          {isRequester && request.helper_id && (
            <Button
              className="w-full h-12 font-black gap-2 bg-green-600 hover:bg-green-700 text-white"
              onClick={() => setLocation(`/request/${requestId}/track`)}
            >
              <Navigation2 className="w-4 h-4" />
              Track Your Helper Live
            </Button>
          )}
          {isRequester && !request.helper_id && isOpen && (
            <Button variant="outline" className="w-full h-12 font-black" onClick={() => setLocation(`/request/${requestId}/track`)}>
              Track Your Request
            </Button>
          )}
          {isHelper && (request.status === "en_route" || request.status === "claimed" || request.status === "arrived") && (
            <Button className="w-full h-12 font-black gap-2" onClick={() => setLocation(`/request/${requestId}`)}>
              <Navigation2 className="w-4 h-4" />
              Continue Helping
            </Button>
          )}
          {!currentUser && isOpen && (
            <Button className="w-full h-12 font-black" onClick={() => setLocation("/login")}>
              Sign In to Help
            </Button>
          )}

          {/* Tip button — shown to the requester once a helper is assigned and
              the request is completed or arrived. Uses wallet balance. */}
          {isRequester && request.helper_id && (
            (request.status === "completed" || request.status === "arrived") && (
              <button
                onClick={() => setShowTip(true)}
                className="w-full h-12 flex items-center justify-center gap-2 bg-yellow-500/10 border border-yellow-500/30 rounded-2xl font-black text-sm text-yellow-400 active:scale-[0.97] transition-all"
              >
                <DollarSign className="w-4 h-4" />
                Send a Tip to {request.helper_name ?? "Helper"}
              </button>
            )
          )}
        </div>
      </div>

      {pendingPayment && (
        <StripePaymentModal
          clientSecret={pendingPayment.clientSecret}
          amount={pendingPayment.amount}
          description={`Pay your helper for: "${request.title}". Your helper receives the funds when the request is completed.`}
          onSuccess={() => {
            setPendingPayment(null);
            toast({ title: "Payment confirmed!", description: "Your request is going live — nearby helpers are being notified." });
            queryClient.invalidateQueries({ queryKey: getGetRequestQueryKey(requestId) });
            queryClient.invalidateQueries({ queryKey: getGetRequestsQueryKey() });
          }}
          onSkip={() => {
            setPendingPayment(null);
            toast({ title: "Payment not completed", description: "Your request stays hidden from helpers until payment is confirmed." });
          }}
          onClose={() => setPendingPayment(null)}
        />
      )}

      {showTip && request.helper_id && (
        <TipModal
          requestId={requestId}
          helperName={request.helper_name ?? "Helper"}
          onClose={() => setShowTip(false)}
        />
      )}
    </div>
  );
}
