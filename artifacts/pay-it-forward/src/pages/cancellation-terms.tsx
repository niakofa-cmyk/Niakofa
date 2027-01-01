import { ArrowLeft, CalendarClock, CircleDollarSign, FileCheck2, ShieldCheck } from "lucide-react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";

export const CANCELLATION_POLICY_VERSION = "cancellation-2026-12-27-v1";

const sections = [
  {
    title: "Pay Now travel and arrival",
    icon: CircleDollarSign,
    body: [
      "Verified travel is a separate cancellation expense, not part of the service payment. If you authorize it before your request is dispatched, the amount is the lowest of the helper’s documented travel cost, 10% of the amount funded for the request, or $10. Evidence is required. We capture no travel expense without that prior authorization, and we never add one retroactively.",
      "A 100% service refund means the service payment is refunded in full. An authorized travel expense, if any, is disclosed and handled separately.",
      "If the helper’s arrival is reliably verified before work starts, the 25% arrival allowance (up to $15) replaces travel; the two never stack. Unconfirmed arrival receives no allowance. Goodwill requests do not guarantee travel reimbursement.",
      "The card authorization is not a charge. It covers the maximum applicable allowance and is separate from the service payment. We do not extend it without your explicit approval. If it expires before the request can safely continue, the request is stopped and the service payment is refunded; an expired authorization cannot be charged.",
    ],
  },
  {
    title: "When a helper cancels before work",
    icon: ShieldCheck,
    body: [
      "You can choose to reopen the request for a replacement helper or cancel for a full service refund. If you choose rematching, the replacement window lasts 15 minutes; if no helper accepts, the service payment is refunded automatically.",
      "If you make no choice within 5 minutes, we cancel and refund automatically. No payment is made for a pre-work cancellation except an authorized expense that an administrator verifies.",
    ],
  },
  {
    title: "Evidence, reviews, disputes, and appeals",
    icon: FileCheck2,
    body: [
      "When a cancellation needs review, both parties receive an immediate notice and have 48 hours to submit evidence. We send a reminder after 24 hours. Only the amount actually disputed stays held; amounts for documented or verified completed work are released, while unperformed or unsupported amounts are refunded.",
      "An administrator decides within 5 business days. Either party may dispute the decision within 7 calendar days. One appeal is allowed, and an administrator decides it within 5 business days. We send a notice at every stage.",
      "Business days are Monday through Friday, excluding observed U.S. federal holidays. Deadlines use America/Chicago and end at 5:00 p.m. Central Time on the calculated business day; we do not use a fixed 120-hour timer.",
      "If a deadline passes, we apply the evidence-based default: release amounts for documented, verified completed work; refund unperformed or unsupported amounts; and allow an arrival payment only when reliable records confirm arrival.",
    ],
  },
  {
    title: "Platform fees and Pay It Forward",
    icon: CalendarClock,
    body: [
      "The platform fee is $0 at launch in every payment mode. Helping on Niakofa is free mutual aid, not paid work: no compensation for a helper's time is promised or owed, and nothing is deducted from any amount actually funded for a request. We do not deduct or relabel payment processing costs as a helper fee. Pay It Forward funds do not subsidize platform operations.",
      "A Pay It Forward request is shown as funded only after the pool reserves the full amount funded for the request plus the maximum applicable cancellation allowance before the request is broadcast. The reserve cannot be negative. Goodwill help has no guaranteed payment or travel allowance.",
      "Any future platform fee would be requester-side, disclosed in advance, and never deducted from an amount funded for a request.",
    ],
  },
];

export default function CancellationTermsPage() {
  const [, setLocation] = useLocation();
  return (
    <main className="min-h-screen bg-background px-4 py-6 text-foreground sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <Button variant="ghost" className="min-h-11 gap-2" onClick={() => setLocation("/request/new")}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to request
        </Button>
        <header className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary">Niakofa · Policy {CANCELLATION_POLICY_VERSION}</p>
          <h1 className="text-3xl font-black tracking-tight">Cancellation, refunds, and fees</h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            These terms explain when service payments are refunded, when a separately authorized cancellation amount may be captured, and how review decisions work. Helping is given freely — these terms govern refunds and cost amounts only, never pay for a helper's time.
          </p>
        </header>
        <div className="space-y-4">
          {sections.map(({ title, icon: Icon, body }) => (
            <section key={title} className="space-y-3 rounded-2xl border border-border bg-card p-5">
              <h2 className="flex items-center gap-2 text-lg font-extrabold">
                <Icon className="h-5 w-5 text-primary" aria-hidden="true" /> {title}
              </h2>
              {body.map((paragraph) => (
                <p key={paragraph} className="text-sm leading-relaxed text-muted-foreground">{paragraph}</p>
              ))}
            </section>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Policy version: {CANCELLATION_POLICY_VERSION}. Questions? Contact support@niakofa.com.
        </p>
      </div>
    </main>
  );
}
