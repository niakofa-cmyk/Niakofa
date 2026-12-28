import { useEffect, useState } from "react";
import { DollarSign } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetRequestQueryKey, getGetRequestsQueryKey, type HelpRequest } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { StripePaymentModal, isStripeConfigured } from "@/components/StripePaymentModal";
import { toast } from "@/hooks/use-toast";
import { authHeaders } from "@/lib/auth";
import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";
import { paymentPromptKind } from "@/lib/payment-due";
import { k, useBasics } from "@/lib/basics";

const apiBase = () => (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

/** Requester-only "Complete Payment" button and checkout for Pay Now requests. */
export function PaymentPrompt({ request, userId }: { request: HelpRequest; userId: number | null | undefined }) {
  const tx = useBasics();
  const queryClient = useQueryClient();
  const [due, setDue] = useState(false);
  const [checkout, setCheckout] = useState<{ clientSecret: string; amount: number } | null>(null);
  const [starting, setStarting] = useState(false);
  const kind = paymentPromptKind(request, userId);
  const requestId = request.id;

  useEffect(() => {
    if (kind !== "emergency") { setDue(false); return; }
    let cancelled = false;
    fetch(`${apiBase()}/api/stripe/payment-due/${requestId}`, { headers: authHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { due?: boolean } | null) => { if (!cancelled) setDue(!!data?.due); })
      .catch(reportClientSideEffectFailure("components.payment-prompt.due"));
    return () => { cancelled = true; };
  }, [kind, requestId, request.status, checkout]);

  if (!kind || (kind === "emergency" && !due)) return null;

  // Asking again for the PaymentIntent is safe: its idempotency key is
  // one-per-request-per-payer, so this resumes the same intent.
  const startCheckout = async () => {
    const amount = request.pay_it_forward_amount;
    if (!amount || amount <= 0) {
      toast({ title: tx(k("Payment amount missing")), description: tx(k("Please contact support so we can fix this request.")), variant: "destructive" });
      return;
    }
    if (!isStripeConfigured()) {
      toast({ title: tx(k("Stripe not configured")), description: tx(k("Ask the admin to add the Stripe API key to enable real payments.")), variant: "destructive" });
      return;
    }
    setStarting(true);
    try {
      const res = await fetch(`${apiBase()}/api/stripe/payment-intent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ requestId, amount, requesterId: userId }),
      });
      if (res.ok) {
        const { clientSecret } = await res.json() as { clientSecret: string };
        setCheckout({ clientSecret, amount });
      } else {
        const err = await res.json().catch(() => ({})) as { error?: string; setup?: string };
        toast({
          title: res.status === 503 ? tx(k("Stripe not configured")) : tx(k("Could not create payment")),
          description: err.setup ?? err.error ?? tx(k("Please try again.")),
          variant: "destructive",
        });
      }
    } catch {
      toast({ title: tx(k("Network error — payment not started")), description: tx(k("Please try again.")), variant: "destructive" });
    } finally {
      setStarting(false);
    }
  };

  const amountText = request.pay_it_forward_amount ? ` — $${request.pay_it_forward_amount.toFixed(2)}` : "";

  return (
    <>
      {kind === "go_live" && (
        <p className="text-xs text-muted-foreground text-center leading-relaxed">
          {tx(k("Helpers can't see this request yet. Complete your payment and it goes live right away — your helper is paid when the work is done."))}
        </p>
      )}
      <Button className="w-full h-12 font-black gap-2" onClick={startCheckout} disabled={starting}>
        <DollarSign className="w-4 h-4" />
        {starting
          ? tx(k("Opening secure checkout…"))
          : `${tx(k("Complete Payment"))}${amountText}${kind === "go_live" ? tx(k(" to Go Live")) : ""}`}
      </Button>
      {checkout && (
        <StripePaymentModal
          clientSecret={checkout.clientSecret}
          amount={checkout.amount}
          description={tx(k("Pay your helper for: {{title}}. Your helper receives the funds when the request is completed."), { title: request.title })}
          onSuccess={() => {
            setCheckout(null);
            toast({ title: tx(k("Payment confirmed!")), description: kind === "go_live" ? tx(k("Your request is going live — nearby helpers are being notified.")) : tx(k("Thank you — your helper's pay is funded.")) });
            queryClient.invalidateQueries({ queryKey: getGetRequestQueryKey(requestId) });
            queryClient.invalidateQueries({ queryKey: getGetRequestsQueryKey() });
          }}
          onSkip={() => {
            setCheckout(null);
            toast({ title: tx(k("Payment not completed")), description: kind === "go_live" ? tx(k("Your request stays hidden from helpers until payment is confirmed.")) : tx(k("You can complete it from this page later.")) });
          }}
          onClose={() => setCheckout(null)}
        />
      )}
    </>
  );
}
