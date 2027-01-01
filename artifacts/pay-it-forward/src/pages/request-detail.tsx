import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

import { useRef, useState } from "react";
import { useRoute, useLocation } from "wouter";
import { ChevronLeft, MapPin, Clock, DollarSign, Heart, Gift, AlertTriangle, Share2, Users, CheckCircle2, Navigation2, ShieldCheck, Flag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import { useGetRequest, useClaimRequest, getGetRequestQueryKey, getGetRequestsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAppContext } from "@/lib/AppContext";
import { toast } from "@/hooks/use-toast";
import { isSensitiveCategory } from "@workspace/trust-tiers";
import { TipModal } from "@/components/TipModal";
import { ReportModal } from "@/components/ReportModal";
import { PaymentPrompt } from "@/components/request/PaymentPrompt";
import { newOperationKey } from "@/lib/retryableMutation";
import { RequestLifecycleTimeline } from "@/components/RequestLifecycleTimeline";
import { useTranslation } from "react-i18next";
import { k, useBasics } from "@/lib/basics";

const URGENCY_CONFIG = {
  emergency: { label: k("Emergency"), color: "text-warning-foreground", bg: "bg-warning", border: "border-warning-foreground", icon: AlertTriangle },
  high: { label: k("High"), color: "text-warning-foreground", bg: "bg-warning", border: "border-warning-foreground", icon: AlertTriangle },
  medium: { label: k("Medium"), color: "text-warning-foreground", bg: "bg-warning", border: "border-warning-foreground", icon: Clock },
  low: { label: k("Low"), color: "text-primary", bg: "bg-primary/10", border: "border-primary/30", icon: Clock },
};

const STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  open: { label: k("Open — Needs Help"), color: "text-green-400" },
  claimed: { label: k("Helper Matched"), color: "text-primary" },
  en_route: { label: k("Helper En Route"), color: "text-yellow-400" },
  arrived: { label: k("Helper Arrived"), color: "text-green-400" },
  completed: { label: k("Completed"), color: "text-muted-foreground" },
  pending_payment: { label: k("Payment Needed — Not Live Yet"), color: "text-yellow-400" },
  pending_owner_approval: { label: k("Pending Owner Approval"), color: "text-yellow-400" },
  cancelled: { label: k("Cancelled"), color: "text-muted-foreground" },
};

function fmtDate(iso: string, locale: string) {
  return new Date(iso).toLocaleDateString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function RequestDetailScreen() {
  const [, params] = useRoute("/request/:id/view");
  const [, setLocation] = useLocation();
  const { t, i18n } = useTranslation();
  const tx = useBasics();
  const { currentUser, helperModeActive, setHelperModeActive } = useAppContext();
  const queryClient = useQueryClient();
  const requestId = parseInt(params?.id || "0", 10);

  const { data: request, isLoading } = useGetRequest(requestId, {
    query: { enabled: !!requestId, queryKey: getGetRequestQueryKey(requestId), refetchInterval: 15000 }
  });

  const [showTip, setShowTip] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const claimOperationKey = useRef(newOperationKey("claim-request", requestId));
  const claimMutation = useClaimRequest({
    request: { headers: { "Idempotency-Key": claimOperationKey.current } },
  });


  const handleShare = async () => {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title: request?.title ?? tx(k("Help Request")), url }).catch(reportClientSideEffectFailure("pages.request-detail.share"));
    } else {
      try {
        await navigator.clipboard.writeText(url);
        toast({ title: tx(k("Link copied!")) });
      } catch (error: unknown) {
        reportClientSideEffectFailure("pages.request-detail.clipboard")(error);
        toast({ title: tx(k("Couldn't copy the link")), description: tx(k("Please try again or share it another way.")), variant: "destructive" });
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
              ? `🛡️ ${tx(k("Verified Helper Required"))}`
              : tx(k("Failed to claim request")),
            description: apiErr.data?.error ?? tx(k("Please try again.")),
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
        <p className="font-bold">{tx(k("Request not found"))}</p>
        <Button variant="outline" onClick={() => setLocation("/")}>{tx(k("Back to map"))}</Button>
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
        <Button variant="ghost" size="icon" onClick={() => setLocation("/")} className="rounded-full shrink-0" aria-label={tx(k("Back to map"))}>
          <ChevronLeft className="w-5 h-5" />
        </Button>
        <span className="font-black text-base truncate flex-1">{tx(k("Request Detail"))}</span>
        <button onClick={handleShare} className="p-2 rounded-full active:bg-muted transition-colors" aria-label={tx(k("Share"))}>
          <Share2 className="w-4 h-4 text-muted-foreground" />
        </button>
      </div>

      <div className="px-4 pt-5 pb-[calc(2rem+env(safe-area-inset-bottom,0px))] space-y-4 max-w-lg mx-auto">
        {/* Title + urgency */}
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full w-fit border ${urgency.bg} ${urgency.border} mb-3`}>
            <UrgencyIcon className={`w-3.5 h-3.5 ${urgency.color}`} />
            <span className={`text-xs font-black uppercase tracking-wider ${urgency.color}`}>{tx(k("{{label}} Priority"), { label: tx(urgency.label) })}</span>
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
            <div className={`font-black text-sm ${status.color}`}>{tx(status.label)}</div>
            <div className="text-xs text-muted-foreground">{tx(k("Posted {{date}}"), { date: fmtDate(request.created_at, i18n.language) })}</div>
          </div>
        </div>
        <RequestLifecycleTimeline status={request.status} />

        {/* Details grid */}
        {isSensitiveCategory(request.category) && (
          <div className="flex items-start gap-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4">
            <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-amber-400">{tx(k("Verified Helper Required"))}</p>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                {tx(k("This request involves care for a vulnerable person. Only Verified Helpers who have completed identity verification or passed a background check can claim it."))}
              </p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="bg-card border border-border rounded-2xl p-3">
            <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">{tx(k("Category"))}</div>
            <div className="font-black text-sm capitalize flex items-center gap-1.5">
              {t(`category.${request.category}`, { defaultValue: request.category.replace(/_/g, " ") })}
              {isSensitiveCategory(request.category) && <ShieldCheck className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
            </div>
          </div>
          <div className="bg-card border border-border rounded-2xl p-3">
            <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">{tx(k("Payment"))}</div>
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
            {((request as typeof request & { sponsor_funded_amount?: number | null }).sponsor_funded_amount ?? 0) > 0 && (
              <div className="text-xs text-muted-foreground mt-1">
                {tx(k("Sponsor funded"))}: ${(request as typeof request & { sponsor_funded_amount?: number | null }).sponsor_funded_amount!.toFixed(2)} {tx(k("secured"))}
              </div>
            )}
          </div>
          {request.neighborhood && (
            <div className="bg-card border border-border rounded-2xl p-3 col-span-2">
              <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">{tx(k("Location"))}</div>
              <div className="flex items-center gap-1.5 font-black text-sm">
                <MapPin className="w-3.5 h-3.5 text-primary" />
                {request.neighborhood}
              </div>
            </div>
          )}
          {request.helper_name && (
            <div className="bg-card border border-border rounded-2xl p-3 col-span-2">
              <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1">{tx(k("Helper"))}</div>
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
              <div className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">{tx(k("Posted by"))}</div>
              <div className="font-black text-sm">{request.requester_name}</div>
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
                  ? tx(k("Claiming…"))
                  : !helperModeActive && currentUser.helper_status === "approved"
                    ? tx(k("Go Online & Accept This Request"))
                    : tx(k("Accept This Request"))}
              </Button>
              {!helperModeActive && currentUser.helper_status !== "approved" && (
                <p className="text-xs text-muted-foreground text-center">
                  {currentUser.helper_status === "pending"
                    ? tx(k("Your helper application is under review — you can still accept this request."))
                    : tx(k("You can accept this request now. Apply as a helper in your Profile to go online and receive nearby requests."))}
                </p>
              )}
            </>
          )}
          <PaymentPrompt request={request} userId={currentUser?.id} />
          {/* Requester: always show track button once a helper is assigned */}
          {isRequester && request.helper_id && (
            <Button
              className="w-full h-12 font-black gap-2 bg-green-600 hover:bg-green-700 text-white"
              onClick={() => setLocation(`/request/${requestId}/track`)}
            >
              <Navigation2 className="w-4 h-4" />
              {tx(k("Track Your Helper Live"))}
            </Button>
          )}
          {isRequester && !request.helper_id && isOpen && (
            <Button variant="outline" className="w-full h-12 font-black" onClick={() => setLocation(`/request/${requestId}/track`)}>
              {tx(k("Track Your Request"))}
            </Button>
          )}
          {isHelper && (request.status === "en_route" || request.status === "claimed" || request.status === "arrived") && (
            <Button className="w-full h-12 font-black gap-2" onClick={() => setLocation(`/request/${requestId}`)}>
              <Navigation2 className="w-4 h-4" />
              {tx(k("Continue Helping"))}
            </Button>
          )}
          {!currentUser && isOpen && (
            <Button className="w-full h-12 font-black" onClick={() => setLocation("/login")}>
              {tx(k("Sign In to Help"))}
            </Button>
          )}

          {/* Report this request — §11 item 2.5 reporting basics: the report
              API has always accepted a request target, but no surface offered
              it, so a suspicious or unsafe request could not be flagged from
              the page where a neighbor encounters it. The requester never
              sees it (the server also rejects self-reports). */}
          {currentUser && !isRequester && (
            <button
              onClick={() => setShowReport(true)}
              className="w-full min-h-11 flex items-center justify-center gap-2 rounded-2xl text-sm font-bold text-muted-foreground hover:text-foreground active:scale-[0.97] transition-all"
              data-testid="button-report-request"
            >
              <Flag className="w-4 h-4" />
              {tx(k("Report this request"))}
            </button>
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
                {tx(k("Send a Tip to {{name}}"), { name: request.helper_name ?? tx(k("Helper")) })}
              </button>
            )
          )}
        </div>
      </div>

      {showReport && currentUser && !isRequester && (
        <ReportModal
          reportedRequestId={requestId}
          reportedName={request.title}
          onClose={() => setShowReport(false)}
        />
      )}

      {showTip && request.helper_id && (
        <TipModal
          requestId={requestId}
          helperName={request.helper_name ?? tx(k("Helper"))}
          onClose={() => setShowTip(false)}
        />
      )}
    </div>
  );
}
