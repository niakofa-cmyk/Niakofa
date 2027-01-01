import { existsSync, readFileSync } from "node:fs";

const requestsRoute = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const moneyGate = readFileSync(new URL("../middlewares/money-gate.ts", import.meta.url), "utf8");
const requestDetail = readFileSync(
  new URL("../../../pay-it-forward/src/pages/request-detail.tsx", import.meta.url),
  "utf8",
);
const walletPage = readFileSync(
  new URL("../../../pay-it-forward/src/pages/wallet.tsx", import.meta.url),
  "utf8",
);

// §11 item 6 (tips removed server-side) — the wallet-tip half: POST
// /requests/:id/tip-wallet moved benevolence_wallet balance from the
// requester to the helper as a tip. Tips are out under the free
// mutual-aid model: helping is never paid, benevolence is an honor
// record — never money — so it cannot be tipped or transferred, and
// gratitude routes into the Pay It Forward Fund in the helper's honor.
// The route no longer exists: no new tip_sent / tip_received rows can
// be created and no wallet balance can move between users. Historical
// tip ledger rows are untouched (part of the honor record's history).
// POST /requests/:id/tip stays as its pre-existing 410 stub, and the
// Stripe payment-intent tip path stays behind the money gate.
describe("wallet tip retirement contract (§11 item 6)", () => {
  it("requests route registers no wallet-tip endpoint", () => {
    expect(requestsRoute).not.toContain('router.post("/requests/:id/tip-wallet"');
    expect(requestsRoute).toContain("POST /requests/:id/tip-wallet — RETIRED");
  });

  it("requests route can no longer create tip ledger rows or move wallet balance for a tip", () => {
    expect(requestsRoute).not.toContain('"tip_sent"');
    expect(requestsRoute).not.toContain('"tip_received"');
    expect(requestsRoute).not.toContain("tip-idempotency");
    expect(requestsRoute).not.toContain("TipWalletBody");
  });

  it("the tip idempotency lib is deleted with the route (pledge-repay has its own)", () => {
    expect(existsSync(new URL("../lib/tip-idempotency.ts", import.meta.url))).toBe(false);
  });

  it("the /tip 410 stub stays (pre-existing retirement)", () => {
    expect(requestsRoute).toContain('router.post("/requests/:id/tip"');
    expect(requestsRoute).toContain("endpoint_retired");
  });

  it("the money gate no longer lists the retired route (nothing left to gate)", () => {
    expect(moneyGate).not.toContain("tip-wallet|");
    expect(moneyGate).not.toContain("|tip-wallet");
    expect(moneyGate).toContain("Wallet tips are NOT listed");
  });

  it("the client tip surface is removed with the route", () => {
    expect(existsSync(new URL("../../../pay-it-forward/src/components/TipModal.tsx", import.meta.url))).toBe(false);
    expect(requestDetail).not.toContain("TipModal");
    expect(requestDetail).not.toContain("Send a Tip");
    expect(walletPage).not.toContain("pendingTip");
    expect(walletPage).not.toContain("tip_amount");
  });
});
