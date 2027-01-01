import { isExactCentAmount } from "./money-amounts";

// Server-side bounds for POST /requests. The generated CreateRequestBody
// schema only checks types, so an API-direct caller (or a negative number
// typed into the amount field) could store an empty title, coordinates off
// the planet, or a negative/huge pay amount that later feeds business
// spending caps, pool-reserve math, and helper pay displays. These bounds
// mirror the request-new form (title 3-80) and cap money at a sane ceiling
// for a single neighborhood help request.
export const MAX_REQUEST_AMOUNT = 10_000;

// Payout policy P2 (adopted 2026-12-30): a Pay Now ("immediate") request
// carries at least $5 — below that, card fees leave the helper almost
// nothing. Pay It Forward and Goodwill are the exempt $0 hardship pathway:
// they never carry a Pay Now amount, so the floor never applies to them.
export const PAID_REQUEST_MINIMUM = 5;

// PIF front cap RETIRED (§11 item 3, slice 5): the $30 per-request front
// cap sized a Pay It Forward request by the pledge amount the pool would
// front at completion. Completion no longer fronts anything (slice 4) —
// the cost fund covers documented out-of-pocket costs on receipt
// approval, never a per-request amount — so no front cap remains. The
// generic MAX_REQUEST_AMOUNT ceiling above still bounds every amount.

export interface RequestCreateFields {
  title: string;
  description?: string | null;
  neighborhood?: string | null;
  lat: number;
  lng: number;
  payment_type?: string | null;
  pay_it_forward_amount?: number | null;
  pledge_amount?: number | null;
}

function amountError(label: string, value: number | null | undefined): string | null {
  if (value == null) return null;
  if (!Number.isFinite(value) || value <= 0) return `${label} must be greater than $0.`;
  if (value > MAX_REQUEST_AMOUNT) {
    return `${label} must be $${MAX_REQUEST_AMOUNT.toLocaleString("en-US")} or less.`;
  }
  // Exact cents only: this amount is charged via Stripe as
  // Math.round(amount * 100) but stored/credited at face value, so a
  // sub-cent amount (10.005) would charge $10.01 while the pool/pledge
  // ledger recorded $10.005.
  if (!isExactCentAmount(value)) {
    return `${label} must be a whole number of cents (for example, $25.50).`;
  }
  return null;
}

/** Returns a user-facing error message, or null when the fields are valid. */
export function validateRequestCreateFields(fields: RequestCreateFields): string | null {
  const title = fields.title.trim();
  if (title.length < 3) return "Title is too short — please use at least 3 characters.";
  if (title.length > 80) return "Title is too long — please use 80 characters or fewer.";
  if (fields.description != null && fields.description.length > 5_000) {
    return "Description is too long — please use 5,000 characters or fewer.";
  }
  if (fields.neighborhood != null && fields.neighborhood.length > 120) {
    return "Neighborhood is too long — please use 120 characters or fewer.";
  }
  if (!Number.isFinite(fields.lat) || fields.lat < -90 || fields.lat > 90) {
    return "Please confirm your pickup location on the map.";
  }
  if (!Number.isFinite(fields.lng) || fields.lng < -180 || fields.lng > 180) {
    return "Please confirm your pickup location on the map.";
  }
  // 0,0 is open ocean in the Gulf of Guinea, never a real pickup location;
  // the request form once defaulted its pin there when no location was
  // chosen, so a stored 0,0 request is a missing location, not a place.
  if (fields.lat === 0 && fields.lng === 0) {
    return "Please confirm your pickup location on the map.";
  }
  const amountErr =
    amountError("Amount to pay", fields.pay_it_forward_amount) ??
    amountError("Pledge amount", fields.pledge_amount);
  if (amountErr) return amountErr;
  // Secured-funding stacking (payment redesign item 1): a Pay Now request
  // broadcasts only money the requester actually pays, so it must carry
  // an amount — a missing amount would post an unfunded "paid" request
  // that no secured fund stands behind. Unfunded help posts explicitly
  // as Goodwill ($0) or Pay It Forward instead. Recurring requests
  // already enforce the same positive-amount rule at creation.
  if (fields.payment_type === "immediate" && fields.pay_it_forward_amount == null) {
    return (
      `Pay Now needs an amount of at least $${PAID_REQUEST_MINIMUM} — nothing is secured behind a Pay Now request with no amount. ` +
      "Enter an amount, or post as Pay It Forward or Goodwill if you can't pay right now."
    );
  }
  // $5 Pay Now floor (see PAID_REQUEST_MINIMUM). Only an amount actually
  // being paid now is floored, and PIF/Goodwill amounts are pledges, not
  // payments.
  if (
    fields.payment_type === "immediate" &&
    fields.pay_it_forward_amount != null &&
    fields.pay_it_forward_amount < PAID_REQUEST_MINIMUM
  ) {
    return (
      `Pay Now requests start at $${PAID_REQUEST_MINIMUM} — below that, card fees leave your helper almost nothing. ` +
      "Raise the amount, or post as Pay It Forward or Goodwill if you can't pay right now."
    );
  }
  return null;
}
