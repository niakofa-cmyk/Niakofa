import { Router } from "express";
import { z } from "zod";
import { db, requestCancellationSettlementsTable } from "@workspace/db";
import { desc, inArray } from "drizzle-orm";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { resolveHeldSettlement } from "../lib/cancellation-settlement";

const router = Router();

router.get("/admin/cancellation-settlements", requireAuth, requireAdmin(), async (_req, res) => {
  const rows = await db
    .select()
    .from(requestCancellationSettlementsTable)
    .where(inArray(requestCancellationSettlementsTable.status, ["needs_review", "payout_pending", "failed", "processing"]))
    .orderBy(desc(requestCancellationSettlementsTable.created_at))
    .limit(100);
  return res.json(rows);
});

const resolveBody = z.object({
  completed_share: z.number().min(0).max(1).optional(),
  arrival_confirmed: z.boolean().optional(),
  note: z.string().max(500).optional(),
});

router.post("/admin/cancellation-settlements/:id/resolve", requireAuth, requireAdmin(), async (req, res) => {
  const id = Number(req.params["id"]);
  const body = resolveBody.safeParse(req.body);
  if (!Number.isInteger(id) || id <= 0 || !body.success) return res.status(400).json({ error: "Invalid request" });
  const result = await resolveHeldSettlement({
    settlementId: id,
    completedShare: body.data.completed_share,
    arrivalConfirmed: body.data.arrival_confirmed,
    note: body.data.note,
  });
  return result.ok ? res.json({ status: result.status }) : res.status(409).json({ error: result.error });
});

export default router;
