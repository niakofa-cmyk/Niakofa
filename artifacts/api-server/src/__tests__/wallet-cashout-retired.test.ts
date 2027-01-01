import { readFileSync } from "node:fs";

const walletRoute = readFileSync(new URL("../routes/wallet.ts", import.meta.url), "utf8");
const moneyGate = readFileSync(new URL("../middlewares/money-gate.ts", import.meta.url), "utf8");

// §11 item 4 (wallet retirement), server-side slice — the item 6 fold-in:
// benevolence is an honor record, never money, so cashing it out retires
// server-side, not just in the client (client surface removed in #180).
// POST /wallet/cashout no longer exists: no new cashout rows can be
// created, no wallet balance can be reserved, and no Stripe transfer can
// be started from a wallet balance. Historical wallet_cashouts rows are
// untouched (their disposition stays owner-gated); the record reads stay
// so members and admins can still see them, and the cashout worker /
// scheduler reconciliation still settle or refund legacy in-flight rows.
describe("wallet cashout creation retirement contract", () => {
  it("wallet route registers no cashout creation endpoint", () => {
    expect(walletRoute).not.toContain('router.post(\n  "/wallet/cashout"');
    expect(walletRoute).not.toContain('"/wallet/cashout",');
    expect(walletRoute).toContain("POST /wallet/cashout — RETIRED");
  });

  it("wallet route can no longer move money (no Stripe, no reservation, no retry enqueue)", () => {
    expect(walletRoute).not.toContain("stripe.transfers");
    expect(walletRoute).not.toContain("buildCashoutTransferParams");
    expect(walletRoute).not.toContain("enqueueCashoutRetry");
    expect(walletRoute).not.toContain("benevolence_wallet");
    expect(walletRoute).not.toContain('"wallet_cashout"');
  });

  it("the cashout record reads stay (history + admin overview)", () => {
    expect(walletRoute).toContain('router.get("/wallet/cashout/history"');
    expect(walletRoute).toContain('router.get("/admin/cashouts"');
  });

  it("the money gate no longer lists the retired route (nothing left to gate)", () => {
    expect(moneyGate).not.toContain("/wallet\\/cashout");
    expect(moneyGate).toContain("cashout creation is NOT listed");
  });
});
