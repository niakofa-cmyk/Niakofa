import { asc, eq, gt } from "drizzle-orm";
import { db, communityPoolLedgerTable, usersTable } from "@workspace/db";
import { roundMoney } from "./community-pool";

/**
 * §11 item (4) remainder — production benevolence-balance disposition.
 *
 * Owner decision (2027-01-01 15:01 CT): existing production
 * benevolence-wallet balances GO TO THE COMMUNITY POOL (the Pay It Forward
 * Fund). The benevolence wallet is retired into a private honor record
 * (§11 item 4, slices #180–#183): it is never money a member can cash out,
 * spend, or transfer, and no conversion here pays any individual — money
 * never reaches a helper's bank. Each balance is converted in the ledger:
 * one positive `benevolence_conversion` entry in the community pool ledger
 * (credited to the member's own community pool when they have one, the
 * global/Tarrant bucket otherwise), and the wallet balance is zeroed. The
 * ledger entry keeps the user_id, so the member's honor record retains the
 * history of what was converted in their name.
 *
 * This is an internal ledger reclassification, not live money movement: no
 * Stripe call, no transfer, no payout. It is therefore deliberately NOT
 * behind the §11-2.65 money gate (which gates external movement); the
 * owner's disposition decision was made with the gate off, and gating the
 * conversion would make the decision unexecutable until movement turns on.
 * Execution is admin-only (see routes/admin-benevolence-disposition.ts).
 *
 * Idempotency: every conversion carries the per-user operation key
 * `benevolence-to-pool:<userId>`. A user whose conversion entry already
 * exists is never converted twice; a re-run after a completed conversion
 * finds only zero balances and converts nothing.
 */

export const BENEVOLENCE_CONVERSION_ENTRY_TYPE = "benevolence_conversion";

export const BENEVOLENCE_CONVERSION_NOTES =
  "Benevolence wallet balance converted to the Pay It Forward Fund per the owner's 2027-01-01 disposition decision (§11 item 4). Honor record retains the history; no individual payout.";

export function benevolenceConversionOperationKey(userId: number): string {
  return `benevolence-to-pool:${userId}`;
}

export interface BenevolenceBalanceRow {
  userId: number;
  /** Cents-exact dollar balance found in the wallet. */
  balance: number;
  communityId: number | null;
}

export interface BenevolenceEnumeration {
  accounts: BenevolenceBalanceRow[];
  count: number;
  /** Cents-exact total across every enumerated account. */
  total: number;
}

export interface BenevolenceConversionResult extends BenevolenceEnumeration {
  /** Accounts whose balance was converted by this run. */
  converted: BenevolenceBalanceRow[];
  /** Accounts skipped because their conversion entry already existed. */
  alreadyConverted: BenevolenceBalanceRow[];
  totalConverted: number;
}

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Keep only balances that survive cents rounding as a real amount. */
export function toBenevolenceBalanceRows(
  rows: { id: number; benevolence_wallet: number; community_id: number | null }[],
): BenevolenceBalanceRow[] {
  return rows
    .map((row) => ({
      userId: row.id,
      balance: roundMoney(row.benevolence_wallet),
      communityId: row.community_id ?? null,
    }))
    .filter((row) => row.balance > 0);
}

export function summarizeBenevolenceBalances(
  accounts: BenevolenceBalanceRow[],
): { count: number; total: number } {
  return {
    count: accounts.length,
    total: roundMoney(accounts.reduce((sum, account) => sum + account.balance, 0)),
  };
}

/**
 * Enumerate every account still holding a benevolence balance (read-only).
 * This is the "enumerate first" half of the disposition: the admin surface
 * shows exactly what a conversion would move before anyone runs it.
 */
export async function enumerateBenevolenceBalances(
  dbOrTx: DbOrTx = db,
): Promise<BenevolenceEnumeration> {
  const rows = await dbOrTx
    .select({
      id: usersTable.id,
      benevolence_wallet: usersTable.benevolence_wallet,
      community_id: usersTable.community_id,
    })
    .from(usersTable)
    .where(gt(usersTable.benevolence_wallet, 0))
    .orderBy(asc(usersTable.id));
  const accounts = toBenevolenceBalanceRows(rows);
  return { accounts, ...summarizeBenevolenceBalances(accounts) };
}

/**
 * Convert every outstanding benevolence balance into the community pool, in
 * one transaction: per account, insert the pool ledger credit (idempotent on
 * the per-user operation key) and zero the wallet. Returns the per-account
 * before/after record the run log documents.
 */
export async function convertBenevolenceBalancesToPool(): Promise<BenevolenceConversionResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: usersTable.id,
        benevolence_wallet: usersTable.benevolence_wallet,
        community_id: usersTable.community_id,
      })
      .from(usersTable)
      .where(gt(usersTable.benevolence_wallet, 0))
      .orderBy(asc(usersTable.id))
      .for("update");
    const accounts = toBenevolenceBalanceRows(rows);

    const converted: BenevolenceBalanceRow[] = [];
    const alreadyConverted: BenevolenceBalanceRow[] = [];
    for (const account of accounts) {
      const operationKey = benevolenceConversionOperationKey(account.userId);
      const [existing] = await tx
        .select({ id: communityPoolLedgerTable.id })
        .from(communityPoolLedgerTable)
        .where(eq(communityPoolLedgerTable.operation_key, operationKey))
        .limit(1);
      if (existing) {
        // A prior run already credited the pool for this account. Zero the
        // wallet defensively so the account cannot be converted twice, and
        // report it as already converted rather than converting again.
        alreadyConverted.push(account);
      } else {
        await tx.insert(communityPoolLedgerTable).values({
          entry_type: BENEVOLENCE_CONVERSION_ENTRY_TYPE,
          operation_key: operationKey,
          amount: account.balance,
          user_id: account.userId,
          community_id: account.communityId,
          notes: BENEVOLENCE_CONVERSION_NOTES,
        });
        converted.push(account);
      }
      await tx
        .update(usersTable)
        .set({ benevolence_wallet: 0 })
        .where(eq(usersTable.id, account.userId));
    }

    return {
      accounts,
      ...summarizeBenevolenceBalances(accounts),
      converted,
      alreadyConverted,
      totalConverted: roundMoney(
        converted.reduce((sum, account) => sum + account.balance, 0),
      ),
    };
  });
}
