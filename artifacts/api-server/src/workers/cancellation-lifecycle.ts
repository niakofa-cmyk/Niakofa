import { and, eq, inArray, isNull, lte } from "drizzle-orm";
import {
  db,
  requestCancellationSettlementsTable,
  requestsTable,
} from "@workspace/db";
import { logger } from "../lib/logger";
import {
  finalizeCancellationDisputeAward,
  resolveCancellationDispute,
  resolveHeldSettlement,
  settleRequestCancellation,
} from "../lib/cancellation-settlement";
import { sendPushToUser } from "../routes/push";

const ACTIVE_REQUEST_STATUSES = ["open", "claimed", "en_route", "arrived"] as const;

async function notifyCancellationParticipants(
  row: { id: number; requester_id: number; helper_id: number | null },
  title: string,
  body: string,
): Promise<void> {
  const recipients = new Set([row.requester_id, row.helper_id].filter((id): id is number => id != null));
  await Promise.all([...recipients].map((userId) =>
    sendPushToUser(userId, { title, body, requestId: row.id, notifType: "task_accepted" })
      .catch((err) => logger.warn({ err, requestId: row.id, userId }, "cancellation lifecycle push failed")),
  ));
}

export async function processCancellationLifecycle(now = new Date()): Promise<void> {
  const choiceTimeouts = await db.select().from(requestsTable).where(and(
    eq(requestsTable.status, "helper_cancelled_pending_choice"),
    lte(requestsTable.cancel_choice_deadline, now),
  )).limit(100);
  for (const row of choiceTimeouts) {
    const [cancelled] = await db.update(requestsTable).set({
      status: "cancelled",
      cancelled_at: now,
      cancel_choice_deadline: null,
      rematch_deadline: null,
      updated_at: now,
    }).where(and(
      eq(requestsTable.id, row.id),
      eq(requestsTable.status, "helper_cancelled_pending_choice"),
      lte(requestsTable.cancel_choice_deadline, now),
    )).returning();
    if (!cancelled) continue;
    const settlement = await settleRequestCancellation({
      request: { ...cancelled, helper_id: row.last_cancelled_by_helper_id },
      actor: "helper",
      reason: "helper_cancel_choice_timeout",
    });
    await notifyCancellationParticipants(
      { id: row.id, requester_id: row.requester_id, helper_id: row.last_cancelled_by_helper_id },
      "Request cancelled and refunded",
      settlement.status === "needs_review"
        ? "No choice was made within 5 minutes. The request is cancelled, the service payment is being refunded, and any authorized travel expense requires administrator verification."
        : "No choice was made within 5 minutes. The request is cancelled and the full service payment is being refunded.",
    );
    logger.info({ requestId: row.id, settlementStatus: settlement.status }, "cancellation lifecycle: choice window expired");
  }

  const rematchTimeouts = await db.select().from(requestsTable).where(and(
    eq(requestsTable.status, "open"),
    lte(requestsTable.rematch_deadline, now),
  )).limit(100);
  for (const row of rematchTimeouts) {
    const [cancelled] = await db.update(requestsTable).set({
      status: "cancelled",
      cancelled_at: now,
      rematch_deadline: null,
      updated_at: now,
    }).where(and(
      eq(requestsTable.id, row.id),
      eq(requestsTable.status, "open"),
      lte(requestsTable.rematch_deadline, now),
    )).returning();
    if (!cancelled) continue;
    const settlement = await settleRequestCancellation({
      request: { ...cancelled, helper_id: row.last_cancelled_by_helper_id },
      actor: "helper",
      reason: "helper_rematch_window_expired",
    });
    await notifyCancellationParticipants(
      { id: row.id, requester_id: row.requester_id, helper_id: row.last_cancelled_by_helper_id },
      "No replacement helper accepted",
      settlement.status === "needs_review"
        ? "The 15-minute rematching window ended. The service payment is being refunded, and any authorized travel expense requires administrator verification."
        : "The 15-minute rematching window ended. The request is cancelled and the full service payment is being refunded.",
    );
    logger.info({ requestId: row.id, settlementStatus: settlement.status }, "cancellation lifecycle: rematch window expired");
  }

  const expiredAuthorizations = await db.select().from(requestsTable).where(and(
    eq(requestsTable.travel_authorization_status, "authorized"),
    lte(requestsTable.travel_authorization_expires_at, now),
    inArray(requestsTable.status, [...ACTIVE_REQUEST_STATUSES]),
  )).limit(100);
  for (const row of expiredAuthorizations) {
    const [cancelled] = await db.update(requestsTable).set({
      status: "cancelled",
      cancelled_at: now,
      travel_authorization_status: "expired",
      updated_at: now,
    }).where(and(
      eq(requestsTable.id, row.id),
      eq(requestsTable.travel_authorization_status, "authorized"),
      lte(requestsTable.travel_authorization_expires_at, now),
      inArray(requestsTable.status, [...ACTIVE_REQUEST_STATUSES]),
    )).returning();
    if (!cancelled) continue;
    const settlement = await settleRequestCancellation({
      request: cancelled,
      actor: "requester",
      reason: "separate_authorization_expired_no_extension",
      now,
    });
    await notifyCancellationParticipants(
      { id: row.id, requester_id: row.requester_id, helper_id: row.helper_id },
      "Request cancelled because the card hold expired",
      "The cancellation authorization expired before the request window ended. It was not extended; the request is cancelled and any service payment is being refunded.",
    );
    logger.info({ requestId: row.id, settlementStatus: settlement.status }, "cancellation lifecycle: card authorization expired");
  }

  const reminders = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.status, "needs_review"),
    lte(requestCancellationSettlementsTable.reminder_due_at, now),
    isNull(requestCancellationSettlementsTable.reminder_sent_at),
  )).limit(100);
  for (const row of reminders) {
    const [marked] = await db.update(requestCancellationSettlementsTable).set({
      reminder_sent_at: now,
      updated_at: now,
    }).where(and(
      eq(requestCancellationSettlementsTable.id, row.id),
      eq(requestCancellationSettlementsTable.status, "needs_review"),
      isNull(requestCancellationSettlementsTable.reminder_sent_at),
    )).returning({ id: requestCancellationSettlementsTable.id });
    if (!marked) continue;
    await notifyCancellationParticipants(
      { id: row.request_id, requester_id: row.requester_id, helper_id: row.helper_id },
      "Evidence reminder for your cancellation review",
      "The evidence window closes 48 hours after the review began. Submit any relevant records as soon as possible.",
    );
  }

  const evidenceClosures = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.status, "needs_review"),
    lte(requestCancellationSettlementsTable.evidence_due_at, now),
    isNull(requestCancellationSettlementsTable.evidence_closed_notified_at),
  )).limit(100);
  for (const row of evidenceClosures) {
    const evidence = row.evidence && typeof row.evidence === "object"
      ? row.evidence as Record<string, unknown>
      : {};
    const preworkTravelClaim = evidence["prework_travel_review"] === true &&
      typeof evidence["helper_travel_claim_cents"] === "number" &&
      (evidence["helper_travel_claim_cents"] as number) > 0;
    const [marked] = await db.update(requestCancellationSettlementsTable).set({
      evidence_closed_notified_at: now,
      updated_at: now,
    }).where(and(
      eq(requestCancellationSettlementsTable.id, row.id),
      eq(requestCancellationSettlementsTable.status, "needs_review"),
      isNull(requestCancellationSettlementsTable.evidence_closed_notified_at),
    )).returning({ id: requestCancellationSettlementsTable.id });
    if (!marked) continue;
    await notifyCancellationParticipants(
      { id: row.request_id, requester_id: row.requester_id, helper_id: row.helper_id },
      "Cancellation evidence window closed",
      preworkTravelClaim
        ? "Submitted travel records remain for administrator review. The service payment is refunded; no travel charge is made unless an authorized expense is verified."
        : "The 48-hour evidence window has closed. An administrator will decide by the five-business-day deadline; no disputed amount was released.",
    );
  }

  const decisionDefaults = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.status, "needs_review"),
    lte(requestCancellationSettlementsTable.decision_due_at, now),
  )).limit(100);
  for (const row of decisionDefaults) {
    const evidence = row.evidence && typeof row.evidence === "object"
      ? row.evidence as Record<string, unknown>
      : {};
    const helperShare = typeof evidence["helper_completed_share"] === "number"
      ? Math.min(1, Math.max(0, evidence["helper_completed_share"] as number))
      : 0;
    const result = await resolveHeldSettlement({
      settlementId: row.id,
      completedShare: row.stage === "after_work_started" ? helperShare : undefined,
      arrivalConfirmed: row.stage === "after_work_started" ? undefined : evidence["arrival_verified"] === true,
      defaulted: true,
      note: "Defaulted at the five-business-day deadline using submitted work and reliable arrival records; unsupported amounts were refunded.",
    });
    if (result.ok) {
      await notifyCancellationParticipants(
        { id: row.request_id, requester_id: row.requester_id, helper_id: row.helper_id },
        "Cancellation review decided by default",
        "The decision used the available verified record. Unsupported or unperformed amounts were refunded; no unconfirmed arrival allowance was paid.",
      );
    }
  }

  const disputedDefaults = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.status, "dispute_pending"),
    lte(requestCancellationSettlementsTable.dispute_decision_due_at, now),
  )).limit(100);
  for (const row of disputedDefaults) {
    // Evidence-based default: work an administrator already verified is paid;
    // a share nobody verified stays unsupported and goes back to the requester.
    const evidence = row.evidence && typeof row.evidence === "object"
      ? row.evidence as Record<string, unknown>
      : {};
    const awardTo = evidence["decision_defaulted"] === false ? "helper" : "requester";
    const result = await resolveCancellationDispute({
      settlementId: row.id,
      awardTo,
      note: awardTo === "helper"
        ? "No dispute decision was recorded within five business days; the amount an administrator had verified as completed is paid to the helper."
        : "No administrator verified the disputed work within five business days; the unsupported amount is awarded to the requester.",
    });
    if (result.ok) {
      await notifyCancellationParticipants(
        { id: row.request_id, requester_id: row.requester_id, helper_id: row.helper_id },
        "Disputed amount decided by default",
        awardTo === "helper"
          ? "No dispute decision was recorded within five business days. The amount verified as completed work goes to the helper. Either party may file the single appeal within 7 calendar days."
          : "No administrator verified the disputed work within five business days. The disputed amount was awarded to the requester and remains held during the 7-calendar-day appeal window; it is refunded if no appeal is filed.",
      );
    }
  }

  const disputeDeadlines = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.status, "settled"),
    lte(requestCancellationSettlementsTable.dispute_deadline_at, now),
    isNull(requestCancellationSettlementsTable.dispute_deadline_notified_at),
  )).limit(100);
  for (const row of disputeDeadlines) {
    if (row.dispute_awarded_to === "requester" && !row.dispute_finalized_at) {
      const finalization = await finalizeCancellationDisputeAward({
        settlementId: row.id,
        now,
      });
      if (!finalization.ok) continue;
    } else if (row.dispute_awarded_to === "helper" && !row.dispute_finalized_at) {
      await db.update(requestCancellationSettlementsTable).set({
        dispute_finalized_at: now,
        updated_at: now,
      }).where(and(
        eq(requestCancellationSettlementsTable.id, row.id),
        isNull(requestCancellationSettlementsTable.dispute_finalized_at),
      ));
    }
    const [marked] = await db.update(requestCancellationSettlementsTable).set({
      dispute_deadline_notified_at: now,
      updated_at: now,
    }).where(and(
      eq(requestCancellationSettlementsTable.id, row.id),
      isNull(requestCancellationSettlementsTable.dispute_deadline_notified_at),
    )).returning({ id: requestCancellationSettlementsTable.id });
    if (!marked) continue;
    await notifyCancellationParticipants(
      { id: row.request_id, requester_id: row.requester_id, helper_id: row.helper_id },
      "Cancellation decision window closed",
      "The seven-calendar-day dispute and appeal window has ended for this settlement.",
    );
  }

  const disputeTimeouts = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.status, "disputed"),
    lte(requestCancellationSettlementsTable.dispute_decision_due_at, now),
  )).limit(100);
  for (const row of disputeTimeouts) {
    const [closed] = await db.update(requestCancellationSettlementsTable).set({
      status: "settled",
      dispute_awarded_to: "helper",
      notes: "The original evidence-based decision stands; the dispute was not decided within five business days.",
      updated_at: now,
    }).where(and(
      eq(requestCancellationSettlementsTable.id, row.id),
      eq(requestCancellationSettlementsTable.status, "disputed"),
    )).returning({ id: requestCancellationSettlementsTable.id });
    if (!closed) continue;
    await notifyCancellationParticipants(
      { id: row.request_id, requester_id: row.requester_id, helper_id: row.helper_id },
      "Dispute deadline passed",
      "No decision was recorded within five business days, so the original evidence-based settlement stands.",
    );
  }

  const appealTimeouts = await db.select().from(requestCancellationSettlementsTable).where(and(
    eq(requestCancellationSettlementsTable.status, "appeal_pending"),
    lte(requestCancellationSettlementsTable.appeal_decision_due_at, now),
  )).limit(100);
  for (const row of appealTimeouts) {
    const [closed] = await db.update(requestCancellationSettlementsTable).set({
      status: "settled",
      appeal_decided_at: now,
      notes: "The prior decision stands because no appeal decision was recorded within five business days.",
      updated_at: now,
    }).where(and(
      eq(requestCancellationSettlementsTable.id, row.id),
      eq(requestCancellationSettlementsTable.status, "appeal_pending"),
    )).returning({ id: requestCancellationSettlementsTable.id });
    if (!closed) continue;
    if (row.dispute_awarded_to === "requester" && !row.dispute_finalized_at) {
      const finalization = await finalizeCancellationDisputeAward({
        settlementId: row.id,
        now,
        force: true,
      });
      if (!finalization.ok) {
        logger.error({ settlementId: row.id, error: finalization.error }, "appeal timeout refund finalization failed");
        continue;
      }
    } else if (row.dispute_awarded_to === "helper" && !row.dispute_finalized_at) {
      await db.update(requestCancellationSettlementsTable).set({
        dispute_finalized_at: now,
        updated_at: now,
      }).where(and(
        eq(requestCancellationSettlementsTable.id, row.id),
        isNull(requestCancellationSettlementsTable.dispute_finalized_at),
      ));
    }
    await notifyCancellationParticipants(
      { id: row.request_id, requester_id: row.requester_id, helper_id: row.helper_id },
      "Appeal decided by default",
        "The prior decision stands because no appeal decision was recorded within five business days. Any requester-awarded amount has been finalized.",
    );
  }
}

export function startCancellationLifecycleWorker(): ReturnType<typeof setInterval> {
  const run = () => processCancellationLifecycle().catch((err) =>
    logger.error({ err }, "cancellation lifecycle worker failed"),
  );
  void run();
  const timer = setInterval(run, 60_000);
  timer.unref?.();
  logger.info("cancellation lifecycle worker started (60-second interval)");
  return timer;
}
