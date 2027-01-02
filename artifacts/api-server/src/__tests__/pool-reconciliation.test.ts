import { readFileSync } from "node:fs";
import {
  POOL_RECONCILIATION_ENTRY_TYPE,
  POOL_RECONCILIATION_NOTES_PREFIX,
  poolReconciliationOffset,
  poolReconciliationOperationKey,
  poolScopeKey,
  summarizePoolScopes,
} from "../lib/pool-reconciliation";
import { isMoneyMovementPath } from "../middlewares/money-gate";

const lib = readFileSync(new URL("../lib/pool-reconciliation.ts", import.meta.url), "utf8");
const route = readFileSync(
  new URL("../routes/admin-pool-reconciliation.ts", import.meta.url),
  "utf8",
);
const routesIndex = readFileSync(new URL("../routes/index.ts", import.meta.url), "utf8");

// §11 item (4) remainder — pool ledger reconciliation to reality.
// Owner directive (2027-01-02): reset the internal ledger so fund balances
// match the verified $0 of real money in Stripe. The correction is ONE
// documented offsetting `adjustment` entry per pool scope — history is
// never deleted or edited — executed admin-only from the /admin panel.
describe("pool ledger reconciliation to $0 (§11 item 4 remainder)", () => {
  it("groups ledger rows into per-scope balances, global bucket first, cents-exact", () => {
    const result = summarizePoolScopes([
      { id: 1, amount: 5, community_id: null },
      { id: 2, amount: -0.45, community_id: null },
      { id: 3, amount: -2.5, community_id: null },
      { id: 4, amount: 10.1, community_id: 7 },
      { id: 5, amount: 0.2, community_id: 7 },
    ]);
    expect(result.scopes).toEqual([
      { communityId: null, balance: 2.05, entryCount: 3, lastEntryId: 3 },
      { communityId: 7, balance: 10.3, entryCount: 2, lastEntryId: 5 },
    ]);
    expect(result.total).toBe(12.35);
    expect(summarizePoolScopes([])).toEqual({ scopes: [], total: 0 });
  });

  it("offsets a balance to exactly zero and keys the entry to scope + ledger head", () => {
    expect(poolReconciliationOffset(2.05)).toBe(-2.05);
    expect(poolReconciliationOffset(-3.5)).toBe(3.5);
    expect(poolReconciliationOffset(0)).toBe(0);
    expect(poolScopeKey(null)).toBe("global");
    expect(poolScopeKey(7)).toBe("community:7");
    expect(poolReconciliationOperationKey(null, 3)).toBe("pool-reconcile-to-zero:global:3");
    expect(poolReconciliationOperationKey(7, 5)).toBe("pool-reconcile-to-zero:community:7:5");
    expect(POOL_RECONCILIATION_ENTRY_TYPE).toBe("adjustment");
    expect(POOL_RECONCILIATION_NOTES_PREFIX).toContain("no history deleted");
  });

  it("reconciles in one transaction: scope rows locked, existing head entry never re-written, reason recorded", () => {
    expect(lib).toContain("db.transaction");
    expect(lib).toContain('.for("update")');
    expect(lib).toContain("communityPoolLedgerTable.operation_key");
    expect(lib).toContain("entry_type: POOL_RECONCILIATION_ENTRY_TYPE");
    expect(lib).toContain("amount: offsetAmount");
    expect(lib).toContain("Reason: ${reason}");
    // The enumeration is a pure read — it must never write.
    const enumerateBody = lib.slice(
      lib.indexOf("export async function enumeratePoolBalances"),
      lib.indexOf("export interface PoolReconciliationResult"),
    );
    expect(enumerateBody).not.toContain(".insert(");
    expect(enumerateBody).not.toContain(".update(");
    // History is never deleted: no delete anywhere in the lib.
    expect(lib).not.toContain(".delete(");
  });

  it("exposes an admin-only enumerate + reconcile pair, validates scope and reason, and registers the router", () => {
    expect(route).toContain('"/admin/pool/reconciliation"');
    expect(route.match(/requireAuth,/g)?.length).toBe(2);
    expect(route.match(/requireAdmin\(\)/g)?.length).toBe(2);
    expect(route.match(/adminLimiter/g)?.length).toBeGreaterThanOrEqual(2);
    expect(route).toContain("enumeratePoolBalances()");
    expect(route).toContain("reconcilePoolScopeToZero({");
    expect(route).toContain("A stated reason");
    expect(routesIndex).toContain("adminPoolReconciliationRouter");
  });

  it("moves no money externally: no Stripe client or transfer call, and not a money-gate path", () => {
    for (const source of [lib, route]) {
      expect(source).not.toContain("new Stripe");
      expect(source).not.toContain("transfers.create");
      expect(source).not.toContain("payouts.create");
      expect(source).not.toContain("paymentIntents");
    }
    // An internal ledger correction the owner ordered with the gate off.
    expect(isMoneyMovementPath("/admin/pool/reconciliation")).toBe(false);
  });
});
