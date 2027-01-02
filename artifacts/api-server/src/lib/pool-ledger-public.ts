/**
 * Public serializer for GET /pool/ledger (unauthenticated transparency feed).
 *
 * The raw ledger row must never be returned as-is: `notes` is free text
 * containing request titles (e.g. "Guaranteed minimum for completed task:
 * <title>", which can carry sensitive details from medical / senior-care /
 * legal categories) and Stripe PaymentIntent ids, `request_id` links a
 * payout to a specific help request, and `paid_out_reference` /
 * `stripe_*_transaction_id` are internal financial identifiers. The
 * per-community ledger (routes/communities.ts) already omits notes for
 * exactly this reason; this serializer applies the same rule here.
 * Only aggregate transparency fields are public, and since the
 * 2027-01-02 hardening the public feed carries no exact amounts at
 * all — exact per-entry money is an approved-member field
 * (includeExactAmounts, used by /pool/my-ledger only).
 */
export interface PoolLedgerPublicRow {
  id: number;
  entry_type: string;
  amount: number;
  created_at: Date | string;
  user_name: string | null;
  /** Sponsor opted into "Anonymous giving" — name must not appear. */
  anonymous_giving?: boolean | null;
  gross_amount_cents: number | null;
  stripe_fee_cents: number | null;
  climate_contribution_cents: number | null;
  net_amount_cents: number | null;
  stripe_verification_status: string | null;
  settlement_status: string | null;
  available_on: Date | string | null;
  paid_out_at: Date | string | null;
}

const ENTRY_LABELS: Record<string, string> = {
  sponsor_contribution: "Community contribution received",
  helper_front: "Helper paid for a completed task",
  guaranteed_minimum: "Guaranteed minimum for a completed task",
  pledge_repayment: "Pay-it-forward repayment received",
  adjustment: "Pool balance adjustment",
};

export interface PublicPoolLedgerOptions {
  /**
   * Name sponsors (first name only) for an authenticated, approved-member
   * audience. The unauthenticated public feed must never name a person:
   * a sponsor's first name was exposed internet-wide even though the only
   * opt-out was the "Anonymous giving" settings toggle, and no client of
   * the public feed renders the name. Members of the sponsor's own
   * community keep the first-name transparency the feed was built for.
   */
  includeSponsorName?: boolean;
  /**
   * Include the exact per-entry money (amount and the gross / fee /
   * climate / net cent breakdown) for an authenticated, approved-member
   * audience. The unauthenticated public feed shows activity only —
   * entry type, description, date, settlement state — never how much
   * money moved (owner-approved hardening, 2027-01-02: public pool
   * reads show health bands instead of exact figures).
   */
  includeExactAmounts?: boolean;
}

export function toPublicPoolLedgerEntry(
  row: PoolLedgerPublicRow,
  options: PublicPoolLedgerOptions = {},
) {
  return {
    id: row.id,
    entry_type: row.entry_type,
    ...(options.includeExactAmounts ? { amount: row.amount } : {}),
    // Only sponsors are named (first name), and only to approved members —
    // helper payouts stay anonymous. A sponsor who turned on "Anonymous
    // giving" ("Niakofa contributions appear as anonymous") must not be
    // named on the member feed either; the leaderboard already honors the
    // toggle, this feed did not.
    display_name:
      options.includeSponsorName &&
      row.entry_type === "sponsor_contribution" &&
      row.user_name
        ? row.anonymous_giving
          ? "Anonymous"
          : row.user_name.split(" ")[0]
        : null,
    description: ENTRY_LABELS[row.entry_type] ?? "Pool activity",
    created_at: row.created_at,
    ...(options.includeExactAmounts
      ? {
          gross_amount_cents: row.gross_amount_cents,
          stripe_fee_cents: row.stripe_fee_cents,
          climate_contribution_cents: row.climate_contribution_cents,
          net_amount_cents: row.net_amount_cents,
        }
      : {}),
    stripe_verification_status: row.stripe_verification_status,
    settlement_status: row.settlement_status,
    available_on: row.available_on,
    paid_out_at: row.paid_out_at,
  };
}
