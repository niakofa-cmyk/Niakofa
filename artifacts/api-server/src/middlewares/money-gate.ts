import type { Request, Response, NextFunction } from "express";
import { isMoneyMovementEnabled } from "../lib/launch-flags";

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
 */
export const MONEY_MOVEMENT_OFF_ERROR =
  "Money movement is off. Niakofa runs on free mutual aid for the pilot: neighbors help neighbors, and no payments, donations, payouts, or cashouts move until the owner turns money movement on.";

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
  // Wallet tips are NOT listed: POST /requests/:id/tip-wallet was retired
  // (§11 item 6 server-side tip retirement) — there is nothing left to gate.
  // Per-request money paths: the /tip 410 stub and Pay It Forward pledge
  // repayment.
  /^\/requests\/[^/]+\/(tip|pledge-repay|repayment-plan)\/?$/i,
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
