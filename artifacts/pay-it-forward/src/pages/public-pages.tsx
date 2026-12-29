/**
 * Public pages — reachable without an account so shared links, search
 * engines, and partners can read what Niakofa is before signing in.
 * Terms/Privacy render the same copy as the login modal (LegalContent).
 * No response-time or monitoring promises: the support mailbox is not
 * confirmed yet, so contact copy stays factual.
 */
import { Link } from "wouter";
import TheMapRemembers from "./the-map-remembers";
import { PrivacyContent, TermsContent } from "@/components/LegalContent";

export const PUBLIC_PAGE_PATHS = [
  "/about",
  "/how-it-works",
  "/help",
  "/safety",
  "/support",
  "/terms",
  "/privacy",
  "/stories",
] as const;

export type PublicPageSlug = "about" | "how-it-works" | "help" | "safety" | "support" | "terms" | "privacy" | "stories";

const NAV: Array<{ href: string; label: string }> = [
  { href: "/how-it-works", label: "How it works" },
  { href: "/stories", label: "Stories" },
  { href: "/about", label: "About" },
  { href: "/help", label: "Help" },
  { href: "/safety", label: "Safety" },
  { href: "/support", label: "Support" },
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/login", label: "Sign in" },
];

export function PublicFooterNav() {
  return (
    <nav aria-label="Niakofa public pages" className="flex flex-wrap items-center justify-center gap-x-1 gap-y-1">
      {NAV.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className="inline-flex min-h-11 items-center px-2 text-xs font-semibold text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 rounded-2xl border border-border bg-card p-5">
      <h2 className="text-lg font-extrabold">{title}</h2>
      <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">{children}</div>
    </section>
  );
}

const PAGES: Record<string, { title: string; intro: string; body: React.ReactNode }> = {
  about: {
    title: "About Niakofa",
    intro: "Help Today. Pay It Forward Tomorrow. Niakofa is a community mutual-aid platform where neighbors help neighbors — solidarity, not charity.",
    body: (
      <>
        <Section title="How it works">
          <p><strong className="text-foreground">Ask.</strong> Describe the help you need and where, in one of the Exchange help categories.</p>
          <p><strong className="text-foreground">Match.</strong> Nearby approved helpers see the request and can claim it. You and your helper coordinate in job-linked messages.</p>
          <p><strong className="text-foreground">Help.</strong> Meet, get the help done, and confirm completion in the app.</p>
          <p><strong className="text-foreground">Pay it forward.</strong> Pay Now pays your helper directly. Pay It Forward is shown as funded only when the community pool has reserved the full amount first. Goodwill help is voluntary, with no promised pay.</p>
        </Section>
        <Section title="Where Niakofa is starting">
          <p>Niakofa is being built first for Fort Worth and Tarrant County, with a controlled, invitation-only pilot before any wider launch. Accounts are reviewed before approval, and exact locations are shared only with the people matched to a request.</p>
          <p>Niakofa is not a professional service marketplace, an employment platform, or an emergency service. All help is provided voluntarily by community members.</p>
        </Section>
        <Section title="Join">
          <p>
            <Link href="/login" className="font-semibold text-primary underline-offset-2 hover:underline">Sign in or create an account</Link>
            {" "}to request help or offer it. New accounts are reviewed before they can take part.
          </p>
        </Section>
      </>
    ),
  },
  help: {
    title: "Help center",
    intro: "Answers to the questions people ask most about using Niakofa.",
    body: (
      <>
        <Section title="How do I request help?">
          <p>Sign in, then tap the + button on the map screen. Describe what you need, pick a category, and set your location. Nearby helpers will be notified.</p>
        </Section>
        <Section title="How does payment work?">
          <p>Pay Now pays your helper directly, and helpers keep 100% of the accepted compensation — the platform fee is $0 at launch. A Pay It Forward request is shown as funded only after the community pool reserves the full amount. Goodwill help has no guaranteed payment. Cancellation and refund rules are in effect now and are on the <Link href="/cancellation-terms" className="font-semibold text-primary underline-offset-2 hover:underline">cancellation terms page</Link>.</p>
        </Section>
        <Section title="How do I become a helper?">
          <p>Create an account and apply as a helper. Once approved, toggle Helper Mode on in the top bar of the map screen and you will start seeing nearby requests you can claim.</p>
        </Section>
        <Section title="Is my location always shared?">
          <p>No — only when helper mode is active or you have an open request, and exact location goes only to the people matched to that request. You control this in Account Privacy. See the <Link href="/privacy" className="font-semibold text-primary underline-offset-2 hover:underline">Privacy Policy</Link>.</p>
        </Section>
        <Section title="Still need help?">
          <p>See the <Link href="/support" className="font-semibold text-primary underline-offset-2 hover:underline">support page</Link> for how to reach us, and the <Link href="/safety" className="font-semibold text-primary underline-offset-2 hover:underline">safety page</Link> if something felt unsafe.</p>
        </Section>
      </>
    ),
  },
  safety: {
    title: "Safety",
    intro: "Niakofa connects neighbors. It is not an emergency service and does not guarantee the safety, quality, or outcome of any help exchange.",
    body: (
      <>
        <Section title="In an emergency">
          <p>If anyone is in immediate danger, call your local emergency number (911 in the United States) first. The SOS button in the app alerts your matched helper and emergency contacts — it is not a rescue service and does not contact emergency services for you.</p>
        </Section>
        <Section title="Meeting safely">
          <p>Meet in public places when possible. Tell someone you trust where you are going. Never pressure a helper or requester — help is given freely, not owed — and stop any exchange that feels wrong.</p>
        </Section>
        <Section title="Reporting">
          <p>Signed-in members can report unsafe behavior from their profile and from message threads, and can block other members. Reports are reviewed by the Niakofa team, and accounts that violate community standards can be moderated, suspended, or removed.</p>
          <p>Community standards: be honest, respect boundaries, no discrimination or harassment, and only request help you genuinely need.</p>
        </Section>
        <Section title="Your location">
          <p>Exact locations are shared only with the people matched to a request. Location shown to other members is approximate. See the <Link href="/privacy" className="font-semibold text-primary underline-offset-2 hover:underline">Privacy Policy</Link> for what is collected and why.</p>
        </Section>
      </>
    ),
  },
  support: {
    title: "Support",
    intro: "How to get help with your Niakofa account.",
    body: (
      <>
        <Section title="Contact">
          <p>Our support contact details are being finalized. Please check this page again. [OWNER TO CONFIRM: confirmed support and privacy contact channels]</p>
          <p>Include the email address on your account and a short description of the problem. Never send your password — Niakofa will never ask for it.</p>
        </Section>
        <Section title="Before you write">
          <p>Many answers are in the <Link href="/help" className="font-semibold text-primary underline-offset-2 hover:underline">help center</Link>. Cancellation, refund, and fee rules are in effect now (platform fee $0 at launch) and are on the <Link href="/cancellation-terms" className="font-semibold text-primary underline-offset-2 hover:underline">cancellation terms page</Link>, and current service state is on the <Link href="/status" className="font-semibold text-primary underline-offset-2 hover:underline">status page</Link>.</p>
          <p>If something felt unsafe during an exchange, signed-in members can report it from their profile or the message thread — see the <Link href="/safety" className="font-semibold text-primary underline-offset-2 hover:underline">safety page</Link>. In an emergency, call 911 first.</p>
        </Section>
      </>
    ),
  },
  terms: {
    title: "Terms of Service",
    intro: "The terms every Niakofa account agrees to at sign-up.",
    body: (
      <div className="space-y-4 rounded-2xl border border-border bg-card p-5 text-sm leading-relaxed text-muted-foreground">
        <p>Version: [OWNER TO CONFIRM] · Last updated: [OWNER TO CONFIRM]</p>
        <TermsContent />
        <p>
          Cancellation, refund, and fee terms are on the{" "}
          <Link href="/cancellation-terms" className="font-semibold text-primary underline-offset-2 hover:underline">cancellation terms page</Link>.
        </p>
      </div>
    ),
  },
  privacy: {
    title: "Privacy Policy",
    intro: "What Niakofa collects, how it is used, and how to reach us about your data.",
    body: (
      <div className="space-y-4 rounded-2xl border border-border bg-card p-5 text-sm leading-relaxed text-muted-foreground">
        <p>Version: [OWNER TO CONFIRM] · Last updated: [OWNER TO CONFIRM]</p>
        <PrivacyContent />
      </div>
    ),
  },
};

PAGES.stories = {
  title: "The Map Remembers",
  intro: "Long-form stories of neighbors helping neighbors — how a Moment becomes a Spark, a Spiral, a Story, and a Legacy. Help today. Pay it forward tomorrow.",
  body: <TheMapRemembers />,
};

PAGES["how-it-works"] = { ...PAGES.about, title: "How Niakofa works" };

export default function PublicPage({ slug }: { slug: PublicPageSlug }) {
  const page = PAGES[slug] ?? PAGES.about!;
  return (
    <main className="min-h-screen bg-background px-4 py-6 text-foreground sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary">Niakofa</p>
          <h1 className="text-3xl font-black tracking-tight">{page.title}</h1>
          <p className="text-sm leading-relaxed text-muted-foreground">{page.intro}</p>
        </header>
        <div className="space-y-4">{page.body}</div>
        <footer className="border-t border-border pt-2 pb-[env(safe-area-inset-bottom)]">
          <PublicFooterNav />
        </footer>
      </div>
    </main>
  );
}
