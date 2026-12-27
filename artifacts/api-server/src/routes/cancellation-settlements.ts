import { Router } from "express";
import { z } from "zod";
import { db, requestCancellationSettlementsTable } from "@workspace/db";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { addCancellationBusinessDays } from "../lib/business-days";
import { holdCancellationDispute, resolveCancellationDispute, resolveHeldSettlement } from "../lib/cancellation-settlement";
import { toParticipantCancellationSettlement } from "../lib/cancellation-settlement-public";
import { sendPushToUser } from "./push";

const router = Router();

router.get("/requests/:id/cancellation-settlement", requireAuth, async (req, res) => {
  const requestId = Number(req.params["id"]);
  if (!Number.isInteger(requestId) || requestId <= 0) return res.status(400).json({ error: "Invalid request id." });
  const [settlement] = await db.select().from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.request_id, requestId))
    .orderBy(desc(requestCancellationSettlementsTable.created_at))
    .limit(1);
  if (!settlement) return res.status(404).json({ error: "No cancellation review was found." });
  if (settlement.requester_id !== req.authenticatedUserId && settlement.helper_id !== req.authenticatedUserId) {
    return res.status(403).json({ error: "Only the request participants can view this review." });
  }
  // Participants get amounts/deadlines only — never Stripe ids, the
  // settlement key, admin/other-party notes, or exact arrival coords.
  return res.json(toParticipantCancellationSettlement(settlement));
});

router.get("/admin/cancellation-settlements", requireAuth, requireAdmin(), async (_req, res) => {
  const rows = await db
    .select()
    .from(requestCancellationSettlementsTable)
    .where(inArray(requestCancellationSettlementsTable.status, ["needs_review", "dispute_pending", "disputed", "appeal_pending", "payout_pending", "failed", "processing"]))
    .orderBy(desc(requestCancellationSettlementsTable.created_at))
    .limit(100);
  return res.json(rows);
});

const resolveBody = z.object({
  completed_share: z.number().min(0).max(1).optional(),
  arrival_confirmed: z.boolean().optional(),
  verified_travel_cents: z.number().int().min(0).optional(),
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
    verifiedTravelCents: body.data.verified_travel_cents,
    note: body.data.note,
  });
  if (!result.ok) return res.status(409).json({ error: result.error });
  const [settlement] = await db.select().from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.id, id)).limit(1);
  if (settlement) {
    const body = result.status === "dispute_pending"
      ? "The administrator paid documented work, refunded unsupported work, and held only the disputed amount for a decision."
      : result.status === "payout_pending"
        ? "The evidence-based decision is recorded, but a helper payout is still processing. The disputed amount remains held."
        : settlement.travel_reimbursement_cents > 0
          ? "The administrator verified and captured a separate authorized travel expense. The service payment was handled separately under the cancellation terms."
          : "The administrator decided using the available evidence. You may dispute this decision within 7 calendar days.";
    for (const userId of new Set([settlement.requester_id, settlement.helper_id].filter((value): value is number => value != null))) {
      sendPushToUser(userId, { title: "Cancellation review decision", body, requestId: settlement.request_id, notifType: "task_accepted" })
        .catch(() => undefined);
    }
  }
  return res.json({ status: result.status });
});

const evidenceBody = z.object({
  completed_share: z.number().min(0).max(1),
  verified_travel_cents: z.number().int().min(0).default(0),
  note: z.string().trim().min(1).max(2000),
});

router.post("/requests/:id/cancellation-evidence", requireAuth, async (req, res) => {
  const requestId = Number(req.params["id"]);
  const body = evidenceBody.safeParse(req.body);
  if (!Number.isInteger(requestId) || requestId <= 0 || !body.success) return res.status(400).json({ error: "Invalid evidence submission." });
  const [settlement] = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.request_id, requestId),
    eq(requestCancellationSettlementsTable.status, "needs_review"),
  )).orderBy(desc(requestCancellationSettlementsTable.created_at)).limit(1);
  if (!settlement) return res.status(404).json({ error: "No active cancellation review was found." });
  if (settlement.helper_id !== req.authenticatedUserId) return res.status(403).json({ error: "Only the assigned helper can submit completed-work evidence." });
  const storedEvidence = settlement.evidence && typeof settlement.evidence === "object"
    ? settlement.evidence as Record<string, unknown>
    : {};
  if (body.data.verified_travel_cents > 0 && storedEvidence["prework_travel_review"] !== true) {
    return res.status(400).json({ error: "A separate travel claim is available only for an eligible pre-work cancellation review." });
  }
  const now = new Date();
  if (!settlement.evidence_due_at || settlement.evidence_due_at.getTime() <= now.getTime()) {
    return res.status(409).json({ error: "The 48-hour evidence window has closed." });
  }
  const submission = {
    helper_completed_share: body.data.completed_share,
    helper_travel_claim_cents: body.data.verified_travel_cents,
    helper_evidence_note: body.data.note,
    helper_evidence_submitted_at: now.toISOString(),
  };
  const [updated] = await db.update(requestCancellationSettlementsTable).set({
    evidence: sql`${requestCancellationSettlementsTable.evidence} || ${JSON.stringify(submission)}::jsonb`,
    updated_at: now,
  }).where(and(
    eq(requestCancellationSettlementsTable.id, settlement.id),
    eq(requestCancellationSettlementsTable.status, "needs_review"),
    sql`${requestCancellationSettlementsTable.evidence_due_at} > ${now}`,
  )).returning({ id: requestCancellationSettlementsTable.id });
  if (!updated) return res.status(409).json({ error: "Evidence could not be saved before the deadline." });
  if (storedEvidence["prework_travel_review"] === true && body.data.verified_travel_cents > 0) {
    for (const userId of new Set([settlement.requester_id, settlement.helper_id].filter((value): value is number => value != null))) {
      sendPushToUser(userId, {
        title: "The helper submitted a travel expense claim",
        body: "The claim is not charged automatically. An administrator will verify the evidence and any authorized amount.",
        requestId,
        notifType: "task_accepted",
      }).catch(() => undefined);
    }
    return res.json({ submitted: true, settlement_status: "needs_review", verified_travel_cents: body.data.verified_travel_cents });
  }
  for (const userId of new Set([settlement.requester_id, settlement.helper_id].filter((value): value is number => value != null))) {
    sendPushToUser(userId, {
      title: "Cancellation evidence received",
      body: "The evidence is saved. An administrator will decide within five business days; only an amount you dispute remains held.",
      requestId,
      notifType: "task_accepted",
    }).catch(() => undefined);
  }
  return res.json({ submitted: true, settlement_status: "needs_review", decision_due_at: settlement.decision_due_at });
});

const disputeBody = z.object({
  disputed_cents: z.number().int().min(1),
  note: z.string().trim().min(1).max(2000),
});

router.post("/requests/:id/cancellation-dispute", requireAuth, async (req, res) => {
  const requestId = Number(req.params["id"]);
  const body = disputeBody.safeParse(req.body);
  if (!Number.isInteger(requestId) || requestId <= 0 || !body.success) return res.status(400).json({ error: "Invalid dispute submission." });
  const [settlement] = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.request_id, requestId),
    inArray(requestCancellationSettlementsTable.status, ["needs_review", "settled"]),
  )).orderBy(desc(requestCancellationSettlementsTable.created_at)).limit(1);
  if (!settlement) return res.status(404).json({ error: "No cancellation decision is available to dispute." });
  if (settlement.requester_id !== req.authenticatedUserId) return res.status(403).json({ error: "Only the requester can dispute this cancellation amount." });
  if (settlement.dispute_submitted_at) return res.status(409).json({ error: "A dispute has already been submitted for this settlement." });
  const now = new Date();
  const withinEvidenceWindow = settlement.status === "needs_review" &&
    settlement.evidence_due_at != null && settlement.evidence_due_at.getTime() > now.getTime();
  const withinDecisionWindow = settlement.status === "settled" &&
    settlement.dispute_deadline_at != null && settlement.dispute_deadline_at.getTime() > now.getTime();
  if (!withinEvidenceWindow && !withinDecisionWindow) return res.status(409).json({ error: "The 48-hour evidence or 7-day dispute window has closed." });
  const maximumDispute = settlement.status === "settled"
    ? settlement.helper_payout_cents
    : settlement.gross_cents;
  if (body.data.disputed_cents > maximumDispute) return res.status(400).json({ error: "Disputed amount exceeds the amount eligible for review." });
  const disputedServiceCents = settlement.status === "settled"
    ? Math.min(body.data.disputed_cents, Math.max(0, settlement.helper_payout_cents - settlement.travel_reimbursement_cents))
    : 0;
  const disputedTravelCents = settlement.status === "settled"
    ? Math.min(
        settlement.travel_reimbursement_cents,
        Math.max(0, body.data.disputed_cents - disputedServiceCents),
      )
    : 0;
  if (settlement.status === "settled") {
    const held = await holdCancellationDispute({
      settlementId: settlement.id,
      disputedCents: body.data.disputed_cents,
      disputedServiceCents,
      disputedTravelCents,
      note: body.data.note,
      now,
    });
    if (!held.ok) return res.status(409).json({ error: held.error });
  } else {
    const [updated] = await db.update(requestCancellationSettlementsTable).set({
      disputed_cents: body.data.disputed_cents,
      disputed_service_cents: 0,
      disputed_travel_cents: 0,
      dispute_note: body.data.note,
      dispute_submitted_at: now,
      dispute_decision_due_at: settlement.decision_due_at ?? addCancellationBusinessDays(now, 5),
      updated_at: now,
    }).where(and(
      eq(requestCancellationSettlementsTable.id, settlement.id),
      eq(requestCancellationSettlementsTable.status, "needs_review"),
      isNull(requestCancellationSettlementsTable.dispute_submitted_at),
    )).returning({ id: requestCancellationSettlementsTable.id });
    if (!updated) return res.status(409).json({ error: "A dispute was already recorded." });
  }
  const disputeNotice = `A $${(body.data.disputed_cents / 100).toFixed(2)} amount is held for evidence review. Undisputed verified work remains paid; the administrator will decide within five business days.`;
  for (const userId of new Set([settlement.requester_id, settlement.helper_id].filter((id): id is number => id != null))) {
    sendPushToUser(userId, {
      title: "The requester disputed part of the cancellation decision",
      body: disputeNotice,
      requestId,
      notifType: "task_accepted",
    }).catch(() => undefined);
  }
  return res.json({
    submitted: true,
    disputed_cents: body.data.disputed_cents,
    decision_due_at: settlement.status === "settled" ? addCancellationBusinessDays(now, 5) : settlement.decision_due_at,
  });
});

router.post("/requests/:id/cancellation-appeal", requireAuth, async (req, res) => {
  const requestId = Number(req.params["id"]);
  const note = z.string().trim().min(1).max(2000).safeParse((req.body as { note?: unknown } | null)?.note);
  if (!Number.isInteger(requestId) || requestId <= 0 || !note.success) return res.status(400).json({ error: "An appeal note is required." });
  const [settlement] = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.request_id, requestId),
    eq(requestCancellationSettlementsTable.status, "settled"),
    sql`${requestCancellationSettlementsTable.dispute_submitted_at} IS NOT NULL`,
  )).orderBy(desc(requestCancellationSettlementsTable.created_at)).limit(1);
  if (!settlement) return res.status(404).json({ error: "No cancellation decision is eligible for appeal." });
  if (![settlement.requester_id, settlement.helper_id].includes(req.authenticatedUserId!)) return res.status(403).json({ error: "Only a case participant can appeal." });
  if (settlement.appeal_submitted_at) return res.status(409).json({ error: "Only one appeal is allowed." });
  const now = new Date();
  if (!settlement.dispute_deadline_at || settlement.dispute_deadline_at.getTime() <= now.getTime()) {
    return res.status(409).json({ error: "The 7-day dispute window has closed." });
  }
  const [updated] = await db.update(requestCancellationSettlementsTable).set({
    appeal_submitted_at: now,
    appeal_decision_due_at: addCancellationBusinessDays(now, 5),
    notes: note.data,
    status: "appeal_pending",
    updated_at: now,
  }).where(and(
    eq(requestCancellationSettlementsTable.id, settlement.id),
    isNull(requestCancellationSettlementsTable.appeal_submitted_at),
  )).returning({ id: requestCancellationSettlementsTable.id });
  if (!updated) return res.status(409).json({ error: "An appeal was already recorded." });
  for (const userId of new Set([settlement.requester_id, settlement.helper_id].filter((value): value is number => value != null))) {
    sendPushToUser(userId, {
      title: "A cancellation appeal was submitted",
      body: "An administrator will decide the single appeal within five business days.",
      requestId,
      notifType: "task_accepted",
    }).catch(() => undefined);
  }
  return res.json({ submitted: true, decision_due_at: addCancellationBusinessDays(now, 5) });
});

router.post("/admin/cancellation-settlements/:id/resolve-dispute", requireAuth, requireAdmin(), async (req, res) => {
  const id = Number(req.params["id"]);
  const body = z.object({
    award_to: z.enum(["helper", "requester"]),
    note: z.string().max(500).optional(),
  }).safeParse(req.body);
  if (!Number.isInteger(id) || id <= 0 || !body.success) return res.status(400).json({ error: "Invalid dispute decision." });
  const result = await resolveCancellationDispute({ settlementId: id, awardTo: body.data.award_to, note: body.data.note });
  if (!result.ok) return res.status(409).json({ error: result.error });
  const [settlement] = await db.select().from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.id, id)).limit(1);
  if (settlement) {
    const wasAppeal = settlement.appeal_submitted_at != null && settlement.appeal_decided_at != null;
    const bodyText = wasAppeal
      ? body.data.award_to === "helper"
        ? "The single appeal is decided. The helper keeps the disputed amount."
        : "The single appeal is decided. The disputed service amount is refunded; any captured travel amount is refunded separately."
      : body.data.award_to === "helper"
        ? "The disputed amount was awarded to the helper. Either party may file the single appeal within 7 calendar days."
        : "The disputed amount was awarded to the requester and remains held during the 7-calendar-day appeal window. If no appeal is filed, it will be refunded then.";
    for (const userId of new Set([settlement.requester_id, settlement.helper_id].filter((value): value is number => value != null))) {
      sendPushToUser(userId, { title: "Disputed amount decided", body: bodyText, requestId: settlement.request_id, notifType: "task_accepted" })
        .catch(() => undefined);
    }
  }
  return res.json({ status: result.status });
});

export default router;
