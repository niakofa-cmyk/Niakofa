/**
 * Admin-only community-pool ledger reconciliation (§11 item 4 remainder).
 *
 * Owner directive (2027-01-02): reset the app's internal ledger to match
 * verified reality — real funds are $0 in Stripe, so every pool scope's
 * ledger balance must read $0. Corrections are documented offsetting
 * entries; history is never deleted. See lib/pool-reconciliation.ts.
 *
 *   GET  /admin/pool/reconciliation — enumerate every pool scope's ledger
 *        balance (read-only; writes nothing).
 *   POST /admin/pool/reconciliation — reconcile ONE scope to $0 with a
 *        stated reason: { community_id: number | null, reason: string }.
 *        A $0 scope is a no-op ("already_zero"); idempotent per ledger
 *        head.
 *
 * The correction is an internal ledger entry (no Stripe, no transfer, no
 * payout), so it is not a money-gate path.
 */
import { Router } from "express";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { adminLimiter } from "../middlewares/rate-limit";
import { logger } from "../lib/logger";
import {
  enumeratePoolBalances,
  reconcilePoolScopeToZero,
} from "../lib/pool-reconciliation";

const router = Router();

router.get(
  "/admin/pool/reconciliation",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (_req, res) => {
    try {
      const enumeration = await enumeratePoolBalances();
      return res.json({
        scopes: enumeration.scopes.map((scope) => ({
          community_id: scope.communityId,
          balance: scope.balance,
          entry_count: scope.entryCount,
          last_entry_id: scope.lastEntryId,
        })),
        total: enumeration.total,
      });
    } catch (error) {
      logger.error({ error }, "Pool reconciliation enumeration failed");
      return res.status(500).json({ error: "Could not enumerate pool balances." });
    }
  },
);

router.post(
  "/admin/pool/reconciliation",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const body = (req.body ?? {}) as { community_id?: unknown; reason?: unknown };
    const communityIdRaw = body.community_id ?? null;
    if (
      communityIdRaw !== null &&
      (typeof communityIdRaw !== "number" ||
        !Number.isInteger(communityIdRaw) ||
        communityIdRaw <= 0)
    ) {
      return res.status(400).json({
        error: "community_id must be a positive integer or null (the global/Tarrant bucket).",
      });
    }
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason || reason.length > 500) {
      return res.status(400).json({
        error: "A stated reason (1–500 characters) is required — corrections are documented, never silent.",
      });
    }
    try {
      const adminUserId =
        (req as { authenticatedUserId?: number }).authenticatedUserId ?? null;
      const result = await reconcilePoolScopeToZero({
        communityId: communityIdRaw as number | null,
        reason,
        adminUserId,
      });
      logger.info(
        {
          adminUserId,
          communityId: result.communityId,
          balanceBefore: result.balanceBefore,
          offsetAmount: result.offsetAmount,
          status: result.status,
          operationKey: result.operationKey,
        },
        "Pool scope reconciled to $0 by admin",
      );
      return res.json({
        community_id: result.communityId,
        balance_before: result.balanceBefore,
        offset_amount: result.offsetAmount,
        balance_after: result.balanceAfter,
        operation_key: result.operationKey,
        entry_id: result.entryId,
        status: result.status,
      });
    } catch (error) {
      logger.error({ error }, "Pool reconciliation failed");
      return res.status(500).json({ error: "Could not reconcile the pool scope." });
    }
  },
);

export default router;
