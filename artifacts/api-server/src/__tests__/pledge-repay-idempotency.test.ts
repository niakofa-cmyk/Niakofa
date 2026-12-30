import { describe, expect, it } from "@jest/globals";
import * as fs from "node:fs";
import { classifyPledgeRepayKeyReuse } from "../lib/pledge-repay-idempotency.js";

/**
 * Pledge-repay key-reuse contract: POST /requests/:id/pledge-repay debits
 * the requester's wallet and credits the pool. Its replay lookup used to
 * match ANY transactions row carrying the Idempotency-Key — a different
 * request, a different amount, or even a wallet-tip row (same key space)
 * all answered 200 "Repayment already recorded" for a request that was
 * never repaid. The classifier scopes a stored row to the one operation
 * it can prove, mirroring classifyTipKeyReuse.
 */
describe("classifyPledgeRepayKeyReuse", () => {
  it("proceeds when no stored row carries the key", () => {
    expect(classifyPledgeRepayKeyReuse(undefined, 42, 500)).toBe("none");
    expect(classifyPledgeRepayKeyReuse(null, 42, 500)).toBe("none");
  });

  it("replays an identical retry (pledge_repayment, same request, same amount)", () => {
    expect(
      classifyPledgeRepayKeyReuse({ request_id: 42, amount: -5, type: "pledge_repayment" }, 42, 500),
    ).toBe("replay");
    // Ledger amounts are REAL dollars — cent rounding must not break replay.
    expect(
      classifyPledgeRepayKeyReuse({ request_id: 7, amount: -2.5, type: "pledge_repayment" }, 7, 250),
    ).toBe("replay");
  });

  it("conflicts when the key was spent on another request or amount", () => {
    expect(
      classifyPledgeRepayKeyReuse({ request_id: 42, amount: -5, type: "pledge_repayment" }, 43, 500),
    ).toBe("conflict");
    expect(
      classifyPledgeRepayKeyReuse({ request_id: 42, amount: -5, type: "pledge_repayment" }, 42, 600),
    ).toBe("conflict");
    expect(
      classifyPledgeRepayKeyReuse({ request_id: null, amount: -5, type: "pledge_repayment" }, 42, 500),
    ).toBe("conflict");
  });

  it("conflicts when the key belongs to another endpoint's ledger row", () => {
    expect(
      classifyPledgeRepayKeyReuse({ request_id: 42, amount: -5, type: "tip_sent" }, 42, 500),
    ).toBe("conflict");
  });
});

describe("pledge-repay route wiring", () => {
  const src = fs.readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
  const pledgeRepay = src.slice(
    src.indexOf('"/requests/:id/pledge-repay"'),
    src.indexOf('"/requests/:id/hardship"'),
  );

  it("classifies the stored row before any wallet movement", () => {
    expect(pledgeRepay).toContain("classifyPledgeRepayKeyReuse");
    expect(pledgeRepay.indexOf("classifyPledgeRepayKeyReuse")).toBeLessThan(
      pledgeRepay.indexOf("db.transaction"),
    );
  });

  it("answers key conflicts with 409 instead of a false success", () => {
    expect(pledgeRepay).toContain("Idempotency-Key already used for a different repayment.");
  });

  it("reports the stored amount on a race replay, not the new attempt's", () => {
    expect(pledgeRepay).toContain("Math.abs(storedRow.amount)");
  });
});
