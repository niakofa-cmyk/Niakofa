import { toPublicPoolLedgerEntry } from "../lib/pool-ledger-public";

describe("toPublicPoolLedgerEntry", () => {
  const base = {
    id: 4,
    entry_type: "guaranteed_minimum",
    amount: -2.5,
    created_at: "2026-12-26T19:10:36.336Z",
    user_name: "Jane Helper",
    gross_amount_cents: null,
    stripe_fee_cents: null,
    climate_contribution_cents: null,
    net_amount_cents: null,
    stripe_verification_status: null,
    settlement_status: null,
    available_on: null,
    paid_out_at: null,
  };

  it("never exposes notes, request linkage, or Stripe/payout identifiers", () => {
    const entry = toPublicPoolLedgerEntry(base) as Record<string, unknown>;
    for (const key of [
      "notes",
      "request_id",
      "user_name",
      "paid_out_reference",
      "stripe_balance_transaction_id",
      "stripe_climate_transaction_id",
    ]) {
      expect(entry).not.toHaveProperty(key);
    }
    expect(JSON.stringify(entry)).not.toContain("Jane Helper");
    expect(entry.description).toBe("Guaranteed minimum for a completed task");
    expect(entry.display_name).toBeNull();
  });

  it("never exposes exact amounts on the unauthenticated public feed", () => {
    const entry = toPublicPoolLedgerEntry({
      ...base,
      entry_type: "sponsor_contribution",
      amount: 25,
      gross_amount_cents: 2500,
      stripe_fee_cents: 103,
      climate_contribution_cents: 25,
      net_amount_cents: 2372,
    }) as Record<string, unknown>;
    for (const key of [
      "amount",
      "gross_amount_cents",
      "stripe_fee_cents",
      "climate_contribution_cents",
      "net_amount_cents",
    ]) {
      expect(entry).not.toHaveProperty(key);
    }
    expect(JSON.stringify(entry)).not.toContain("2500");
    expect(entry.entry_type).toBe("sponsor_contribution");
    expect(entry.description).toBe("Community contribution received");
  });

  it("keeps exact amounts for the approved-member feed", () => {
    const entry = toPublicPoolLedgerEntry(
      {
        ...base,
        entry_type: "sponsor_contribution",
        amount: 25,
        gross_amount_cents: 2500,
        net_amount_cents: 2372,
      },
      { includeSponsorName: true, includeExactAmounts: true },
    );
    expect(entry.amount).toBe(25);
    expect(entry.gross_amount_cents).toBe(2500);
    expect(entry.net_amount_cents).toBe(2372);
  });

  it("names only sponsors, by first name, with a generic description", () => {
    const entry = toPublicPoolLedgerEntry(
      {
        ...base,
        entry_type: "sponsor_contribution",
        amount: 25,
        user_name: "Sam Sponsor",
      },
      { includeSponsorName: true },
    );
    expect(entry.display_name).toBe("Sam");
    expect(entry.description).toBe("Community contribution received");
  });

  it("never names a sponsor on the unauthenticated public feed", () => {
    const entry = toPublicPoolLedgerEntry({
      ...base,
      entry_type: "sponsor_contribution",
      amount: 25,
      user_name: "Sam Sponsor",
    }) as Record<string, unknown>;
    expect(entry.display_name).toBeNull();
    expect(JSON.stringify(entry)).not.toContain("Sam");
    expect(entry.description).toBe("Community contribution received");
  });
});

describe("toPublicPoolLedgerEntry anonymous giving", () => {
  it("masks a sponsor who opted into anonymous giving", () => {
    const entry = toPublicPoolLedgerEntry({
      id: 5,
      entry_type: "sponsor_contribution",
      amount: 25,
      created_at: "2026-12-28T12:27:54.000Z",
      user_name: "Sam Sponsor",
      anonymous_giving: true,
      gross_amount_cents: null,
      stripe_fee_cents: null,
      climate_contribution_cents: null,
      net_amount_cents: null,
      stripe_verification_status: null,
      settlement_status: null,
      available_on: null,
      paid_out_at: null,
    }, { includeSponsorName: true });
    expect(entry.display_name).toBe("Anonymous");
    expect(JSON.stringify(entry)).not.toContain("Sam");
  });
});
