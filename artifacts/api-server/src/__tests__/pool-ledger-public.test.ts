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
