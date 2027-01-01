import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 item 4 / §14 (adopted 2026-12-31): the
// benevolence wallet retires as money and becomes an honor RECORD.
// The wallet page's main view no longer presents the benevolence
// balance as a dollar "Goodwill Fund" balance, no longer shows
// Earned/Received dollar totals in the hero, and offers no cashout —
// no button, no drawer, no POST /wallet/cashout call. Benevolence is
// never transferable, redeemable, or convertible to money; money
// lives only in the Community Cost Fund. This pin covers the wallet
// page hero + cashout surface only: the scheduled-payment
// pay-from-balance flow and the server cashout route resolve with
// their own items (server-side retirement is item 6), and production
// balances stay owner-gated.
const wallet = readFileSync(
  new URL("../../pages/wallet.tsx", import.meta.url),
  "utf8",
);

describe("wallet — benevolence is an honor record, not money (§11 item 4)", () => {
  it("presents benevolence as an honor record, not a dollar fund balance", () => {
    expect(wallet).toContain("Benevolence — Honor Record");
    expect(wallet).toContain("Neighbors Helped");
    expect(wallet).not.toContain("Goodwill Fund</div>");
    expect(wallet).not.toContain("Donations, goodwill &amp; community support");
  });

  it("states benevolence can never be cashed out, spent, or transferred", () => {
    expect(wallet).toContain("It is never money: it cannot be cashed out, spent, or transferred.");
    expect(wallet).toContain("Money lives only in the Community Cost Fund");
  });

  it("offers no cashout surface", () => {
    expect(wallet).not.toContain("Cash Out");
    expect(wallet).not.toContain("cashoutOpen");
    expect(wallet).not.toContain("handleCashout");
    expect(wallet).not.toContain("/api/wallet/cashout");
    expect(wallet).not.toContain("Transfer ${cashoutAmount");
  });

  it("hero shows no Earned/Received dollar totals", () => {
    expect(wallet).not.toContain(">Earned<");
    expect(wallet).not.toContain(">Received<");
  });

  it("Received record tab and stats row show counts, never dollar totals", () => {
    expect(wallet).not.toContain("totalEarned");
    expect(wallet).not.toContain("totalTips");
    expect(wallet).not.toContain("Total Received");
    expect(wallet).not.toContain("Tips Received");
    expect(wallet).not.toContain("Paid Jobs");
    expect(wallet).toContain("Helps Completed");
    expect(wallet).toContain("Entries in This Record");
    expect(wallet).toContain("This record is honor, not a balance");
  });
});
