import { isExactCentAmount } from "./money-amounts";

// Server-side bounds for POST /requests. The generated CreateRequestBody
// schema only checks types, so an API-direct caller (or a negative number
// typed into the amount field) could store an empty title, coordinates off
// the planet, or a negative/huge pay amount that later feeds business
// spending caps, pool-reserve math, and helper pay displays. These bounds
// mirror the request-new form (title 3-80) and cap money at a sane ceiling
// for a single neighborhood help request.
export const MAX_REQUEST_AMOUNT = 10_000;

export interface RequestCreateFields {
  title: string;
  description?: string | null;
  neighborhood?: string | null;
  lat: number;
  lng: number;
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
  return (
    amountError("Amount to pay", fields.pay_it_forward_amount) ??
    amountError("Pledge amount", fields.pledge_amount)
  );
}
