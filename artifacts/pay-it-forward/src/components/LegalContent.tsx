// Shared Terms/Privacy copy: the login modal and the public /terms and
// /privacy pages render this exact text so the two surfaces cannot drift.
export function TermsContent() {
  return (
    <>
      <p className="text-xs text-muted-foreground">Version: 1.0 · Last updated: December 31, 2026</p>
      <section>
        <h3 className="font-black text-foreground mb-1">1. What Niakofa Is</h3>
        <p>Niakofa is a community mutual-aid platform where neighbors help neighbors. It is <strong>not</strong> a professional service marketplace, employment platform, or emergency service. All help is provided voluntarily by community members.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">2. Your Responsibilities</h3>
        <p>You are responsible for the accuracy of your profile, the requests you make, and the help you offer. You agree not to use Niakofa for illegal activities, solicitation, or to misrepresent your identity or qualifications.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">3. Safety &amp; Liability</h3>
        <p>Niakofa does not guarantee the safety, quality, or outcome of any help transaction. By using this platform you acknowledge that all interactions are at your own discretion and risk. Niakofa is not liable for any damages, injuries, or losses arising from community interactions.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">4. Community Standards</h3>
        <p>All users must treat each other with dignity and respect. Discrimination, harassment, or exploitative behavior will result in immediate account termination. Niakofa reserves the right to moderate, suspend, or remove accounts that violate community standards.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">5. Help &amp; the Community Cost Fund</h3>
        <p>Help on Niakofa is given freely: helpers are volunteers, are never paid for their time, and no payment, tip, or guaranteed minimum is promised or owed for helping. The community cost fund is funded voluntarily and covers only documented out-of-pocket costs of helping (such as receipts and at-cost mileage), and only when a reimbursement is approved under the fund&apos;s written policy — a reimbursement repays an expense, is never payment for time, and is not promised or owed. Where a payment is processed, you agree to Stripe&apos;s terms of service.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">6. Changes to These Terms</h3>
        <p>Niakofa may update these terms at any time. Continued use after notice of changes constitutes acceptance. Contact support@niakofa.com with questions.</p>
      </section>
    </>
  );
}

export function PrivacyContent() {
  return (
    <>
      <p className="text-xs text-muted-foreground">Version: 1.0 · Last updated: December 31, 2026</p>
      <section>
        <h3 className="font-black text-foreground mb-1">1. What We Collect</h3>
        <p>We collect your name, email, approximate location (city/GPS), help requests, and interaction history. We do <strong>not</strong> sell your data to advertisers or third parties.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">2. How We Use It</h3>
        <p>Your data is used to match helpers to requests, power Nia&apos;s AI assistance, detect safety issues, and improve the platform. Location data is fuzzed (~100 meters) before being shared with other users.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">3. Nia AI</h3>
        <p>Nia uses your location, request history, and city context to personalize responses. Conversations are used to improve Nia but are not shared publicly. You can delete your conversation history at any time from your profile.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">4. Data Retention</h3>
        <p>Your data is retained while your account is active. You may request account deletion at any time by emailing support@niakofa.com. Deleted accounts are purged within 30 days, except where legally required to retain records.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">5. Push Notifications</h3>
        <p>If you enable push notifications, we store your device subscription token to send you relevant alerts. You can revoke this at any time from your device settings.</p>
      </section>
      <section>
        <h3 className="font-black text-foreground mb-1">6. Contact</h3>
        <p>For privacy requests or questions: <strong>privacy@niakofa.com</strong></p>
      </section>
    </>
  );
}
