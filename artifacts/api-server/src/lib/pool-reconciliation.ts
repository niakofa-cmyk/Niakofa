import { asc, eq, isNull } from "drizzle-orm";
import { db, communityPoolLedgerTable } from "@workspace/db";
import { roundMoney } from "./community-pool";

/**
 * §11 item (4) remainder — community-pool ledger reconciliation to reality.
 *
 * Owner directive (2027-01-02 00:37 CT): "reset the app's internal ledger,
 * so we can have an accurate account of funds." Verified ground truth
 * (live Stripe check 2027-01-02 00:28 CT): the Niakofa Stripe balance is
 * $0.00 available / $0.00 pending — the only real money ever in was a $5
 * test contribution, auto-paid out ($4.50 to the owner's bank, $0.50
 * Stripe fee) before manual payouts were set. The pool ledger still
 * carries a $2.05 ghost balance from that contribution's bookkeeping
 * (+$5.00 contribution, −$0.45 booked fee, −$2.50 retired-model
 * "guaranteed minimum" ledger-only adjustment).
 *
 * This module posts the documented OFFSETTING entry that brings one pool
 * scope's ledger balance to exactly $0: an `adjustment` entry (the schema's
 * audited-correction type) for the negative of the current balance, with
 * the admin's stated reason in the notes. Ledger history is NEVER deleted
 * or edited — corrections are offsetting entries with a stated reason, so
 * the original entries and the correction both stay visible forever.
 *
 * Scope: a pool scope is one community_id bucket; NULL is the
 * global/Tarrant County bucket (migration 0047). Reconciliation is per
 * scope so one community's correction can never consume another's funds.
 *
 * This is an internal ledger correction, not live money movement: no
 * Stripe call, no transfer, no payout. It is therefore deliberately NOT
 * behind the §11-2.65 money gate (same doctrine as the benevolence
 * disposition); execution is admin-only (see
 * routes/admin-pool-reconciliation.ts).
 *
 * Idempotency: the offsetting entry's operation key pins the scope and the
 * ledger head it reconciled (`pool-reconcile-to-zero:<scope>:<lastId>`).
 * A re-run finds a $0 balance and writes nothing; a duplicate submission
 * against the same ledger head finds the existing entry and writes
 * nothing. New entries after a reconciliation change the head, so a later
 * reconciliation is a distinct, separately documented event.
 */

export const POOL_RECONCILIATION_ENTRY_TYPE = "adjustment";

export const POOL_RECONCILIATION_NOTES_PREFIX =
  "Ledger reconciliation to $0 — owner directive 2027-01-02 (ledger reset to reality; real funds verified $0 in Stripe). Offsetting entry only; no history deleted.";

export function poolScopeKey(communityId: number | null): string {
  return communityId == null ? "global" : `community:${communityId}`;
}

export function poolReconciliationOperationKey(
  communityId: number | null,
  throughLedgerId: number,
): string {
  return `pool-reconcile-to-zero:${poolScopeKey(communityId)}:${throughLedgerId}`;
}

/** The signed offset that brings a balance to exactly $0, cents-exact. */
export function poolReconciliationOffset(balance: number): number {
  const offset = roundMoney(-balance);
  // Normalize -0 so a zero balance's offset serializes and compares as 0.
  return offset === 0 ? 0 : offset;
}

export interface PoolScopeBalance {
  communityId: number | null;
  /** Cents-exact SUM(amount) across the scope's ledger entries. */
  balance: number;
  entryCount: number;
  /** Highest ledger entry id in the scope (the reconciliation head). */
  lastEntryId: number | null;
}

export interface PoolBalanceEnumeration {
  scopes: PoolScopeBalance[];
  /** Cents-exact total across every scope. */
  total: number;
}

/**
 * Group raw ledger rows into per-scope balances. Pure so the enumeration
 * shape is unit-testable without a database.
 */
export function summarizePoolScopes(
  rows: { id: number; amount: number; community_id: number | null }[],
): PoolBalanceEnumeration {
  const byScope = new Map<string, PoolScopeBalance>();
  for (const row of rows) {
    const communityId = row.community_id ?? null;
    const key = poolScopeKey(communityId);
    const scope = byScope.get(key) ?? {
      communityId,
      balance: 0,
      entryCount: 0,
      lastEntryId: null,
    };
    scope.balance = roundMoney(scope.balance + row.amount);
    scope.entryCount += 1;
    scope.lastEntryId = scope.lastEntryId == null ? row.id : Math.max(scope.lastEntryId, row.id);
    byScope.set(key, scope);
  }
  const scopes = [...byScope.values()].sort((a, b) => {
    if (a.communityId == null) return -1;
    if (b.communityId == null) return 1;
    return a.communityId - b.communityId;
  });
  return {
    scopes,
    total: roundMoney(scopes.reduce((sum, scope) => sum + scope.balance, 0)),
  };
}

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Enumerate every pool scope's current ledger balance (read-only). This is
 * the "show exactly what would be offset" half of the reset: the admin
 * surface lists each scope's balance before anyone reconciles it.
 */
export async function enumeratePoolBalances(
  dbOrTx: DbOrTx = db,
): Promise<PoolBalanceEnumeration> {
  const rows = await dbOrTx
    .select({
      id: communityPoolLedgerTable.id,
      amount: communityPoolLedgerTable.amount,
      community_id: communityPoolLedgerTable.community_id,
    })
    .from(communityPoolLedgerTable)
    .orderBy(asc(communityPoolLedgerTable.id));
  return summarizePoolScopes(rows);
}

export interface PoolReconciliationResult {
  communityId: number | null;
  balanceBefore: number;
  /** The offsetting amount written (0 when nothing was written). */
  offsetAmount: number;
  balanceAfter: number;
  operationKey: string | null;
  entryId: number | null;
  /** "reconciled" = offset written; "already_zero" = balance already $0. */
  status: "reconciled" | "already_zero";
}

/**
 * Reconcile ONE pool scope to $0 in a single transaction: lock the scope's
 * ledger rows, re-read its balance, and — when non-zero — insert the one
 * offsetting `adjustment` entry carrying the admin's reason. Returns the
 * before/after record the admin surface (and the run log) documents.
 */
export async function reconcilePoolScopeToZero(input: {
  communityId: number | null;
  reason: string;
  adminUserId: number | null;
}): Promise<PoolReconciliationResult> {
  const { communityId, reason, adminUserId } = input;
  return db.transaction(async (tx) => {
    const scopeFilter =
      communityId == null
        ? isNull(communityPoolLedgerTable.community_id)
        : eq(communityPoolLedgerTable.community_id, communityId);
    const rows = await tx
      .select({
        id: communityPoolLedgerTable.id,
        amount: communityPoolLedgerTable.amount,
        community_id: communityPoolLedgerTable.community_id,
      })
      .from(communityPoolLedgerTable)
      .where(scopeFilter)
      .orderBy(asc(communityPoolLedgerTable.id))
      .for("update");
    const { scopes } = summarizePoolScopes(rows);
    const scope = scopes[0];
    const balanceBefore = scope?.balance ?? 0;
    const lastEntryId = scope?.lastEntryId ?? null;

    if (balanceBefore === 0 || lastEntryId == null) {
      return {
        communityId,
        balanceBefore,
        offsetAmount: 0,
        balanceAfter: balanceBefore,
        operationKey: null,
        entryId: null,
        status: "already_zero" as const,
      };
    }

    const operationKey = poolReconciliationOperationKey(communityId, lastEntryId);
    const [existing] = await tx
      .select({ id: communityPoolLedgerTable.id })
      .from(communityPoolLedgerTable)
      .where(eq(communityPoolLedgerTable.operation_key, operationKey))
      .limit(1);
    if (existing) {
      // A prior run already offset this exact ledger head; the balance it
      // left is $0 by construction, so there is nothing further to write.
      return {
        communityId,
        balanceBefore,
        offsetAmount: 0,
        balanceAfter: balanceBefore,
        operationKey,
        entryId: existing.id,
        status: "already_zero" as const,
      };
    }

    const offsetAmount = poolReconciliationOffset(balanceBefore);
    const [entry] = await tx
      .insert(communityPoolLedgerTable)
      .values({
        entry_type: POOL_RECONCILIATION_ENTRY_TYPE,
        operation_key: operationKey,
        amount: offsetAmount,
        community_id: communityId,
        notes: `${POOL_RECONCILIATION_NOTES_PREFIX} Reason: ${reason} Recorded by admin user ${adminUserId ?? "unknown"}.`,
      })
      .returning({ id: communityPoolLedgerTable.id });

    return {
      communityId,
      balanceBefore,
      offsetAmount,
      balanceAfter: roundMoney(balanceBefore + offsetAmount),
      operationKey,
      entryId: entry?.id ?? null,
      status: "reconciled" as const,
    };
  });
}
