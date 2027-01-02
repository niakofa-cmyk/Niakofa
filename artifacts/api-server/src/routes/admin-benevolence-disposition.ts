/**
 * Admin-only benevolence-balance disposition (§11 item 4 remainder).
 *
 * Owner decision (2027-01-01): existing production benevolence-wallet
 * balances go to the community pool (the Pay It Forward Fund) — enumerate
 * first, convert in the ledger, no payout to any individual.
 *
 *   GET  /admin/wallet/benevolence-disposition — enumerate every account
 *        still holding a balance, with the total a conversion would move.
 *        Read-only; moves nothing.
 *   POST /admin/wallet/benevolence-disposition — run the conversion once:
 *        one pool ledger credit per account, wallet zeroed, per-account
 *        before/after returned. Idempotent — a re-run converts nothing.
 *
 * The conversion is an internal ledger reclassification (no Stripe, no
 * transfer, no payout), so it is not a money-gate path; see
 * lib/benevolence-disposition.ts for the full reasoning.
 */
import { Router } from "express";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { adminLimiter } from "../middlewares/rate-limit";
import { logger } from "../lib/logger";
import {
  convertBenevolenceBalancesToPool,
  enumerateBenevolenceBalances,
} from "../lib/benevolence-disposition";

const router = Router();

router.get(
  "/admin/wallet/benevolence-disposition",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (_req, res) => {
    try {
      const enumeration = await enumerateBenevolenceBalances();
      return res.json({
        accounts: enumeration.accounts.map((account) => ({
          user_id: account.userId,
          balance: account.balance,
          community_id: account.communityId,
        })),
        count: enumeration.count,
        total: enumeration.total,
      });
    } catch (error) {
      logger.error({ error }, "Benevolence disposition enumeration failed");
      return res.status(500).json({ error: "Could not enumerate benevolence balances." });
    }
  },
);

router.post(
  "/admin/wallet/benevolence-disposition",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    try {
      const result = await convertBenevolenceBalancesToPool();
      logger.info(
        {
          adminUserId: (req as { authenticatedUserId?: number }).authenticatedUserId ?? null,
          convertedCount: result.converted.length,
          alreadyConvertedCount: result.alreadyConverted.length,
          totalConverted: result.totalConverted,
        },
        "Benevolence balances converted to the community pool",
      );
      const serialize = (account: (typeof result.accounts)[number]) => ({
        user_id: account.userId,
        balance_before: account.balance,
        balance_after: 0,
        community_id: account.communityId,
      });
      return res.json({
        converted: result.converted.map(serialize),
        already_converted: result.alreadyConverted.map(serialize),
        count: result.count,
        total: result.total,
        total_converted: result.totalConverted,
      });
    } catch (error) {
      logger.error({ error }, "Benevolence disposition conversion failed");
      return res.status(500).json({ error: "Could not convert benevolence balances." });
    }
  },
);

export default router;
