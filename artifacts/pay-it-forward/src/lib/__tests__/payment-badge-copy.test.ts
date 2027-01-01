import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Payments HIGH (guaranteed-pay copy): a request's payment_type only says
// HOW it would be paid, never that money has been paid or secured. Badges
// must name the payment method ("Pay Now" / "Pay It Forward"), never claim
// a completed or guaranteed payment ("Paid" / "Pool pays" / "guaranteed") —
// an unpaid, refunded or emergency Pay Now request is not paid, and a Pay
// It Forward request is funded only after the pool actually reserves it.
const card = readFileSync(new URL("../../components/RequestCard.tsx", import.meta.url), "utf8");
const browse = readFileSync(new URL("../../pages/requests-browse.tsx", import.meta.url), "utf8");
const helperDashboard = readFileSync(new URL("../../pages/helper-dashboard.tsx", import.meta.url), "utf8");
const requestActive = readFileSync(new URL("../../pages/request-active.tsx", import.meta.url), "utf8");
const requestNew = readFileSync(new URL("../../pages/request-new.tsx", import.meta.url), "utf8");
const communityPoolView = readFileSync(new URL("../../components/community/CommunityPoolView.tsx", import.meta.url), "utf8");
const poolHealthStrip = readFileSync(new URL("../../components/PoolHealthStrip.tsx", import.meta.url), "utf8");
const wallet = readFileSync(new URL("../../pages/wallet.tsx", import.meta.url), "utf8");
const bottomNav = readFileSync(new URL("../../components/BottomNav.tsx", import.meta.url), "utf8");
const profile = readFileSync(new URL("../../pages/profile.tsx", import.meta.url), "utf8");
const cancellationTerms = readFileSync(new URL("../../pages/cancellation-terms.tsx", import.meta.url), "utf8");
const i18n = readFileSync(new URL("../../i18n.ts", import.meta.url), "utf8");

describe("request payment badge copy", () => {
  it("labels Pay Now requests as Pay Now, never Paid", () => {
    expect(card).toContain("Pay Now");
    expect(card).not.toContain("> Paid");
    expect(browse).toContain('immediate:      { label: "Pay Now"');
    expect(browse).not.toContain('label: "Paid"');
  });

  it("labels Pay It Forward requests by method, never as pool-paid", () => {
    expect(browse).toContain('pay_it_forward: { label: "Pay It Forward"');
    expect(browse).not.toContain("Pool pays");
  });

  it("shows helper earnings estimates without promising guaranteed pay", () => {
    expect(card).not.toContain("guaranteed`");
    expect(card).not.toContain("pool guarantee");
    expect(card).toContain("Goodwill / community support");
  });

  // Secured-funding stacking (payment redesign item 1, adopted 2026-12-30):
  // helper-facing surfaces may advertise only funds actually secured for the
  // request. A Pay It Forward pledge is not secured at broadcast (the pool
  // front is not yet reserved), so no surface may present it as pool-paid,
  // pool-guaranteed, or as a projected dollar figure from hours × rate.
  it("helper dashboard never advertises PIF requests as pool-paid or pool-guaranteed", () => {
    expect(helperDashboard).not.toContain("Pool pays");
    expect(helperDashboard).not.toContain("Pool guarantees");
    expect(helperDashboard).not.toContain("your projected pay");
    expect(helperDashboard).toContain("Pledges $");
  });

  it("request card shows PIF duration without an unsecured dollar estimate", () => {
    expect(card).not.toContain("est. $");
    expect(card).not.toContain("* 15");
  });

  // The top-up retirement (PR #124) removed the mechanism behind every
  // remaining "pool guarantees the floor" surface: the request form's pool
  // card and the pool health copy must describe the floor rate as a
  // posting-time record and the pool as funding only what its secured
  // balance covers — never a guarantee. (The helper dashboard's wage card
  // was later retired outright under the free mutual-aid model — see the
  // floor-rate test below.)
  it("request form pool card never promises a pool-guaranteed wage", () => {
    expect(requestNew).not.toContain("pool guarantees helpers");
    expect(requestNew).not.toContain("guaranteed-minimum pool");
    expect(requestNew).toContain("only promised what's actually funded");
  });

  // Free mutual-aid §11 item 2.6 remainder (2027-01-01): the helper
  // dashboard's Community Floor Rate card is retired outright — under
  // the free model there is no wage floor for a helper's time to
  // advertise, honest or otherwise. The full pin lives in
  // helper-dashboard-mutual-aid.test.ts.
  it("helper dashboard no longer presents a floor rate at all", () => {
    expect(helperDashboard).not.toContain("Your Guaranteed Wage");
    expect(helperDashboard).not.toContain("guaranteed minimum");
    expect(helperDashboard).not.toContain("Community Floor Rate");
    expect(helperDashboard).not.toContain("minimum_hourly_rate");
  });

  it("pool health copy never calls helper pay guaranteed", () => {
    expect(communityPoolView).not.toContain("covers guaranteed helper pay");
    expect(communityPoolView).not.toContain("keep helper pay guaranteed");
    expect(communityPoolView).not.toContain("to guarantee helper pay");
    expect(poolHealthStrip).not.toContain("Helper guarantee");
    expect(poolHealthStrip).not.toContain("guaranteed helper payments");
  });

  // Free mutual-aid copy sweep \u00a711.2 remainder (adopted 2026-12-31):
  // helping is given freely, so in-app surfaces must not project or label
  // pay as "earnings". Historical money a helper actually received stays
  // visible in the wallet as a record \u2014 labeled "Received", never earnings.
  it("helper dashboard shows no earnings projection", () => {
    expect(helperDashboard).not.toContain("Earning Potential");
    expect(helperDashboard).not.toContain("projectionNearby");
    expect(helperDashboard).not.toContain("earned from the PIF community pool");
    expect(helperDashboard).toContain("Help Is Given Freely");
  });

  it("request card and pool strip never frame secured funds as earnings or helper pay", () => {
    expect(card).not.toContain("Est. earnings");
    expect(card).toContain("Funds secured:");
    expect(poolHealthStrip).not.toContain("funded helper payments");
    expect(poolHealthStrip).toContain("documented real costs of helping");
  });

  it("wallet labels the helper money record Received, not Earnings", () => {
    expect(wallet).not.toContain('k("Total Lifetime Earnings")');
    expect(wallet).not.toContain('k("Earnings")');
    // §11 item 4 slice 3: the Received record's dollar total itself is
    // retired — the record shows counts, never a "Total Received" sum.
    expect(wallet).not.toContain('k("Total Received")');
    expect(wallet).toContain('k("Entries in This Record")');
  });

  // Legacy-money disposition §11 item 2.6 remainder: the helper-mode
  // bottom-nav tab pointed at the helper dashboard but was labeled
  // "Earnings" (with a dollar-sign icon) — under the free mutual-aid model
  // helping is not earnings. It is now "Helping", and the wallet main
  // view's Stripe lines describe money actually received, never earnings.
  it("helper bottom-nav tab is Helping, not Earnings", () => {
    expect(bottomNav).not.toContain("nav.earnings");
    expect(bottomNav).toContain('labelKey: "nav.helping"');
    expect(bottomNav).toContain("icon: HeartHandshake");
    expect(i18n).toContain('helping: "Helping"');
    expect(i18n).toContain('helping: "Ayudando"');
    expect(i18n).not.toContain('earnings: "Earnings"');
    expect(i18n).not.toContain('earnings: "Ganancias"');
  });

  it("wallet main-view Stripe lines never call received money earnings", () => {
    expect(wallet).not.toContain("Earnings transfer to your bank via Stripe Connect");
    expect(wallet).not.toContain("immediate-pay job earnings");
    expect(wallet).toContain("Money you have received transfers to your bank via Stripe Connect");
    expect(wallet).toContain("money you have received can transfer directly to your bank");
  });

  // Same 2.6 family: the profile Payout Setup modal's payouts-active card
  // called received money "Earnings" — under the free mutual-aid model it
  // describes money actually received, never earnings.
  it("profile Payout Setup modal never calls received money earnings", () => {
    expect(profile).not.toContain("Earnings transfer directly to your bank account via Stripe.");
    expect(profile).toContain("Money you have received transfers directly to your bank account via Stripe.");
  });

  // Same 2.6 family: the cancellation terms described funded amounts as
  // helper "compensation" — under the free mutual-aid model the page now
  // frames itself as refunds and cost amounts only, never pay for time.
  // Settlement mechanics (fees/allowances/reserve) are unchanged; their
  // server-side disposition is §11 item 6.
  it("cancellation terms never frame funded amounts as helper compensation", () => {
    expect(cancellationTerms).not.toContain("accepted compensation");
    expect(cancellationTerms).not.toContain("helper compensation");
    expect(cancellationTerms).not.toContain("earns no allowance");
    expect(cancellationTerms).toContain("no compensation for a helper's time is promised or owed");
    expect(cancellationTerms).toContain("never pay for a helper's time");
    expect(cancellationTerms).toContain("the full amount funded for the request");
  });

  it("active-request Help Chain never promises pool pay without a pledge", () => {
    expect(requestActive).not.toContain("Pool pays you on completion");
    expect(requestActive).not.toContain("Instant Pay");
    expect(requestActive).toContain("fronts the requester's pledge");
    expect(requestActive).toContain("not paid work");
  });
});
