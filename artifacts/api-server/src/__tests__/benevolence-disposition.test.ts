import { readFileSync } from "node:fs";
import {
  BENEVOLENCE_CONVERSION_ENTRY_TYPE,
  BENEVOLENCE_CONVERSION_NOTES,
  benevolenceConversionOperationKey,
  summarizeBenevolenceBalances,
  toBenevolenceBalanceRows,
} from "../lib/benevolence-disposition";
import { isMoneyMovementPath } from "../middlewares/money-gate";

const lib = readFileSync(new URL("../lib/benevolence-disposition.ts", import.meta.url), "utf8");
const route = readFileSync(
  new URL("../routes/admin-benevolence-disposition.ts", import.meta.url),
  "utf8",
);
const routesIndex = readFileSync(new URL("../routes/index.ts", import.meta.url), "utf8");

// §11 item (4) remainder — production benevolence-balance disposition.
// Owner decision (2027-01-01): existing benevolence-wallet balances go to
// the community pool (the Pay It Forward Fund) — enumerate first, convert
// in the ledger, no payout to any individual. The conversion machinery is
// admin-only and idempotent; executing it against production rows is the
// admin POST below, never a side effect of a read.
describe("benevolence balance disposition (§11 item 4 remainder)", () => {
  it("rounds balances to cents and drops dust that rounds to zero", () => {
    const rows = toBenevolenceBalanceRows([
      { id: 1, benevolence_wallet: 12.345, community_id: 1 },
      { id: 2, benevolence_wallet: 0.004, community_id: null },
      { id: 3, benevolence_wallet: 7, community_id: 34 },
    ]);
    expect(rows).toEqual([
      { userId: 1, balance: 12.35, communityId: 1 },
      { userId: 3, balance: 7, communityId: 34 },
    ]);
  });

  it("summarizes an enumeration with a cents-exact total", () => {
    expect(
      summarizeBenevolenceBalances([
        { userId: 1, balance: 10.1, communityId: 1 },
        { userId: 2, balance: 0.2, communityId: null },
      ]),
    ).toEqual({ count: 2, total: 10.3 });
    expect(summarizeBenevolenceBalances([])).toEqual({ count: 0, total: 0 });
  });

  it("keys each conversion idempotently to the user", () => {
    expect(benevolenceConversionOperationKey(42)).toBe("benevolence-to-pool:42");
    expect(BENEVOLENCE_CONVERSION_ENTRY_TYPE).toBe("benevolence_conversion");
    expect(BENEVOLENCE_CONVERSION_NOTES).toContain("no individual payout");
  });

  it("converts in one transaction: ledger credit per account, wallet zeroed, existing entries never re-credited", () => {
    expect(lib).toContain("db.transaction");
    expect(lib).toContain('.for("update")');
    expect(lib).toContain("communityPoolLedgerTable.operation_key");
    expect(lib).toContain("entry_type: BENEVOLENCE_CONVERSION_ENTRY_TYPE");
    expect(lib).toContain("user_id: account.userId");
    expect(lib).toContain("community_id: account.communityId");
    expect(lib).toContain("benevolence_wallet: 0");
    // The enumeration is a pure read — it must never write.
    const enumerateBody = lib.slice(
      lib.indexOf("export async function enumerateBenevolenceBalances"),
      lib.indexOf("export async function convertBenevolenceBalancesToPool"),
    );
    expect(enumerateBody).not.toContain(".insert(");
    expect(enumerateBody).not.toContain(".update(");
  });

  it("exposes an admin-only enumerate + convert pair and registers the router", () => {
    expect(route).toContain('"/admin/wallet/benevolence-disposition"');
    expect(route.match(/requireAuth,/g)?.length).toBe(2);
    expect(route.match(/requireAdmin\(\)/g)?.length).toBe(2);
    expect(route.match(/adminLimiter/g)?.length).toBeGreaterThanOrEqual(2);
    expect(route).toContain("enumerateBenevolenceBalances()");
    expect(route).toContain("convertBenevolenceBalancesToPool()");
    expect(routesIndex).toContain("adminBenevolenceDispositionRouter");
  });

  it("moves no money externally: no Stripe client or transfer call, and not a money-gate path", () => {
    for (const source of [lib, route]) {
      expect(source).not.toContain("new Stripe");
      expect(source).not.toContain("transfers.create");
      expect(source).not.toContain("payouts.create");
      expect(source).not.toContain("paymentIntents");
    }
    // The conversion is an internal ledger reclassification the owner
    // ordered with the gate off; the money gate's movement paths stay
    // exactly as they were.
    expect(isMoneyMovementPath("/admin/wallet/benevolence-disposition")).toBe(false);
  });
});
