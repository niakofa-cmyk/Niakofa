import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";

// POST /users/:id/scheduled-payments/:spId/pay-from-wallet credited
// pledge_paid with no outstanding-balance cap: scheduling never capped the
// installment, and a direct pledge could shrink the balance afterwards, so
// paying an installment could inflate pledge_paid past pledge_amount (the
// overpayment POST /users/:id/pledge was capped against). The route must
// pre-check with isValidPledgePaymentAmount and re-check atomically in the
// transaction UPDATE, rolling the wallet debit back on a race.
describe("scheduled-payment pay-from-wallet pledge cap", () => {
  const source = readFileSync("src/routes/users.ts", "utf8");
  const routeStart = source.indexOf("scheduled-payments/:spId/pay-from-wallet");
  const routeEnd = source.indexOf('router.get("/users/handle/:username"', routeStart);
  const route = source.slice(routeStart, routeEnd);

  it("pre-checks the installment against the outstanding pledge balance", () => {
    expect(routeStart).toBeGreaterThan(-1);
    expect(route).toContain(
      "isValidPledgePaymentAmount(sp.amount, pledge.pledge_amount, pledge.pledge_paid)",
    );
    expect(route).toContain('code: "pledge_balance_exceeded"');
  });

  it("re-checks the cap atomically in the pledge_paid UPDATE", () => {
    expect(route).toContain(
      "ROUND((COALESCE(${requestsTable.pledge_paid}, 0) + ${sp.amount}) * 100) <= ROUND(${requestsTable.pledge_amount} * 100)",
    );
    expect(route).toContain("if (!credited) throw new Error(");
  });

  it("requires an approved account like the sibling pledge routes", () => {
    // Denial flips approval_status without suspending, so requireAuth alone
    // let a denied account debit its stored wallet balance here while
    // POST /users/:id/pledge and POST /users/:id/scheduled-payment blocked it.
    const routeLine = source
      .split("\n")
      .find((line) => line.includes('router.post("/users/:id/scheduled-payments/:spId/pay-from-wallet"'));
    expect(routeLine).toContain("requireApproved");
    expect(routeLine).toContain("requireOwnership()");
  });

  it("surfaces transaction races as 409 instead of an unhandled 500", () => {
    expect(route).toContain('code: "payment_conflict"');
  });
});
