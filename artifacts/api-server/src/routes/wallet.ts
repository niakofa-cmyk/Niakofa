/**
 * Wallet Routes — cashout RECORDS (reads only)
 *
 * POST /wallet/cashout — RETIRED (§11 item 4, server-side fold-in with item 6)
 *   Creating a cashout transferred a helper's benevolence balance to
 *   their connected Stripe bank account. Under the adopted free mutual-aid
 *   model benevolence is an honor record, never money: it cannot be cashed
 *   out, spent, or transferred, and money lives only in the Pay It Forward
 *   Fund. The client cash-out surface was removed in #180; the creation
 *   route is now removed server-side as well, so no new cashout rows can
 *   be created. Historical wallet_cashouts rows are untouched — their
 *   disposition stays owner-gated — and the reads below keep them visible.
 *   The cashout worker / scheduler reconciliation still settle or refund
 *   any legacy in-flight rows; they create nothing new.
 *
 * GET /admin/cashouts
 *   Admin overview of all cashout records (latest 100, newest first).
 *
 * GET /wallet/cashout/history
 *   Returns the authenticated helper's cashout rows (up to 50), newest first.
 */
import { Router, type Request, type Response } from "express";
import { requireAuth, requireApproved } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { db, walletCashoutsTable, usersTable } from "@workspace/db";
import { eq, sql, desc } from "drizzle-orm";
import { adminLimiter } from "../middlewares/rate-limit";

const router = Router();

// ── GET /admin/cashouts — admin overview of all cashout records ───────────────
// Returns latest 100 cashout records joined with user info for the admin panel.
// Ordered by most-recent first so stuck/failed rows surface immediately.
router.get("/admin/cashouts", requireAuth, requireAdmin(), adminLimiter, async (_req: Request, res: Response) => {
    const rows = await db
      .select({
        id: walletCashoutsTable.id,
        user_id: walletCashoutsTable.user_id,
        user_name: usersTable.name,
        user_email: usersTable.email,
        amount: walletCashoutsTable.amount,
        state: walletCashoutsTable.state,
        stripe_transfer_id: walletCashoutsTable.stripe_transfer_id,
        stripe_account_id: walletCashoutsTable.stripe_account_id,
        notes: walletCashoutsTable.notes,
        created_at: walletCashoutsTable.created_at,
        updated_at: walletCashoutsTable.updated_at,
      })
      .from(walletCashoutsTable)
      .leftJoin(usersTable, eq(usersTable.id, walletCashoutsTable.user_id))
      .orderBy(desc(walletCashoutsTable.created_at))
      .limit(100);
    return res.json(rows);
});

// ── GET /wallet/cashout/history ───────────────────────────────────────────────
router.get("/wallet/cashout/history", requireAuth, requireApproved, async (req: Request, res: Response) => {
  const userId = req.authenticatedUserId!;
  const rows = await db
    .select()
    .from(walletCashoutsTable)
    .where(eq(walletCashoutsTable.user_id, userId))
    .orderBy(sql`${walletCashoutsTable.created_at} DESC`)
    .limit(50);
  return res.json(rows);
});

export default router;
