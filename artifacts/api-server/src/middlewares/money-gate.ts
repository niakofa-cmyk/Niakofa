import type { Request, Response, NextFunction } from "express";
import { isMoneyMovementEnabled, MONEY_MOVEMENT_OFF_ERROR } from "../lib/launch-flags";

export { MONEY_MOVEMENT_OFF_ERROR };

/**
 * §11 item 2.65 — the server money gate (owner-adopted 2027-01-01, panel
 * round 5). The audit lane found the paid model reachable end-to-end with
 * no kill switch: anonymous donations open, POST /stripe/payout without a
 * release gate, cashout/Connect UI reachable, and money workers running
 * unconditionally. This gate is the single server-enforced perimeter over
 * every money-movement route: while FEATURE_MONEY_MOVEMENT is not "true"
 * (the pilot default), money movement is OFF for everyone — there is no
 * admin exception, because the owner switches movement on explicitly by
 * setting the flag, never per-request.
 *
 * Scope notes:
 * - Writes only. Reads (balances, history, statuses) stay open so members
 *   can still see their records under the free mutual-aid model.
 * - The Stripe webhook is never gated: money already authorized must
 *   still be recorded (same rule as the launch gate).
 * - Request creation is NOT gated: Goodwill / $0 help requests carry no
 *   money and are the pilot's core surface. The PIF/tip/repayment paths
 *   below are the money-moving subroutes.
 * - Money workers check `isMoneyMovementEnabled()` themselves before
 *   moving money (payout, cashout, pool minimums).
 *
 * STRIPE-WRITE INVENTORY (coverage closure, 2027-01-02 — every Stripe
 * write in the API server, and how the gate covers it; the contract test
 * money-gate-inventory.test.ts scans the source and fails if a write
 * appears that is not listed there):
 * - Route-gated by this middleware: pool contribute/donate PaymentIntent
 *   creates (routes/pool.ts), civic budget payment-intent create and
 *   receipt-cancel PaymentIntent cancel (routes/civic-funding.ts), griot
 *   hub pledge PaymentIntent create (routes/griot.ts), and routes/stripe.ts
 *   request payment-intent + cancellation-authorization creates/cancels
 *   and Connect accounts.create / accountLinks.create (onboard route).
 * - Service-gated: lib/payout-service.ts transfers.create (assert in
 *   executeHelperPayout, #203); lib/request-refund.ts refunds.create
 *   (gate check reports failed, never issues); cancellation-settlement
 *   PaymentIntent capture + cancel and transfers.createReversal and the
 *   dispute-finalization refunds.create (assertMoneyMovementEnabled at
 *   each write; already-moved recording stays ungated).
 * - Worker/scheduler-gated: cashout-worker transfers.create (entry gate
 *   in processCashout + the final-failure reconciliation probe is gated
 *   in handleCashoutFailure); scheduler cashout reconciliation
 *   transfers.create probe (whole scan defers while off — the probe
 *   would CREATE a transfer that never reached Stripe).
 * - Named exception, by doctrine: the Stripe WEBHOOK (routes/stripe.ts)
 *   is never gated — it records money already authorized/moved; its one
 *   write, cancelling an incomplete cancellation-authorization, prevents
 *   a capture and moves no money.
 * - Owner decision 2027-01-02: reversals and refunds are gated too,
 *   with no exceptions by default; a legacy case that genuinely needs
 *   one while the switch is off requires the owner's explicit call.
 * - Topology: one production process (index.ts starts the API, the
 *   BullMQ workers and the schedulers together), so a single
 *   FEATURE_MONEY_MOVEMENT value governs every ring above and the
 *   healthz attestation reads that same process's flag.
 */
// Express routing is case-insensitive, so these must be too. Paths are
// matched against req.path inside the /api router (no /api prefix).
const MONEY_MOVEMENT_PATHS: RegExp[] = [
  // Community pool money in: member contributions + anonymous donations.
  /^\/pool\/(contribute|donate)\/?$/i,
  // Stripe money movement: request payments, cancellation authorizations,
  // Connect onboarding (creates a payout destination), and helper payout —
  // the payout route previously had no release gate; it is closed inside
  // this perimeter.
  /^\/stripe\/(payment-intent|cancellation-authorization-intent|cancellation-authorization-confirm|connect\/onboard|payout)\/?$/i,
  // Wallet cashout creation is NOT listed: the route itself was retired
  // (§11 item 4 server-side retirement) — there is nothing left to gate.
  // Sponsor money in: a budget payment intent is the only civic-funding
  // route that moves money (receipts settle via the webhook).
  /^\/civic\/funding\/budgets\/[^/]+\/payment-intent\/?$/i,
  // Sponsor receipt cancellation cancels a live PaymentIntent in Stripe —
  // a Stripe write against a money-in reservation, so it sits inside the
  // perimeter too (coverage closure, 2027-01-02); while the gate is off a
  // legacy reserved receipt stays reserved until the owner turns movement
  // on or directs the case explicitly.
  /^\/civic\/funding\/receipts\/[^/]+\/cancel\/?$/i,
  // Wallet tips are NOT listed: POST /requests/:id/tip-wallet was retired
  // (§11 item 6 server-side tip retirement) — there is nothing left to gate.
  // Per-request money paths: the /tip 410 stub and Pay It Forward pledge
  // repayment.
  /^\/requests\/[^/]+\/(tip|pledge-repay|repayment-plan)\/?$/i,
  // Griot hub pledges: POST /griot/hubs/:id/pledges creates a Stripe
  // PaymentIntent — money in, so it sits inside the perimeter (money-gate
  // coverage closure, 2027-01-02 panel audit). Hub reads and crisis
  // declare/clear carry no money and stay open.
  /^\/griot\/hubs\/[^/]+\/pledges\/?$/i,
];

export function isMoneyMovementPath(path: string): boolean {
  return MONEY_MOVEMENT_PATHS.some((pattern) => pattern.test(path));
}

export function moneyGate(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  if (isMoneyMovementEnabled()) return next();
  if (!isMoneyMovementPath(req.path)) return next();
  res.status(403).json({ error: MONEY_MOVEMENT_OFF_ERROR, error_code: "MONEY_MOVEMENT_OFF" });
}
