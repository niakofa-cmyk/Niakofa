/**
 * Participant view of a cancellation settlement.
 *
 * The raw row carries internals neither participant should receive:
 * Stripe refund/transfer ids, the settlement idempotency key, admin
 * notes, the other party's dispute/evidence notes, exact arrival
 * coordinates inside the evidence blob, and reminder/notification
 * bookkeeping. Participants keep the amounts, stage/status, deadlines,
 * and the two evidence flags the request page actually reads.
 */
export interface CancellationSettlementRow {
  id: number;
  request_id: number;
  actor: string;
  stage: string;
  payment_type: string;
  gross_cents: number;
  helper_payout_cents: number;
  requester_refund_cents: number;
  travel_reimbursement_cents: number;
  verified_expense_cents: number;
  completed_share: number;
  helper_id: number | null;
  requester_id: number;
  evidence: unknown;
  status: string;
  evidence_due_at: Date | string | null;
  decision_due_at: Date | string | null;
  disputed_cents: number;
  disputed_service_cents: number;
  disputed_travel_cents: number;
  dispute_submitted_at: Date | string | null;
  dispute_decision_due_at: Date | string | null;
  dispute_deadline_at: Date | string | null;
  dispute_awarded_to: string | null;
  appeal_submitted_at: Date | string | null;
  appeal_decision_due_at: Date | string | null;
  appeal_decided_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  [key: string]: unknown;
}

export function toParticipantCancellationSettlement(row: CancellationSettlementRow) {
  const evidence =
    row.evidence && typeof row.evidence === "object"
      ? (row.evidence as Record<string, unknown>)
      : {};
  const travelClaim = evidence["helper_travel_claim_cents"];
  return {
    id: row.id,
    request_id: row.request_id,
    actor: row.actor,
    stage: row.stage,
    payment_type: row.payment_type,
    gross_cents: row.gross_cents,
    helper_payout_cents: row.helper_payout_cents,
    requester_refund_cents: row.requester_refund_cents,
    travel_reimbursement_cents: row.travel_reimbursement_cents,
    verified_expense_cents: row.verified_expense_cents,
    completed_share: row.completed_share,
    helper_id: row.helper_id,
    requester_id: row.requester_id,
    status: row.status,
    evidence: {
      prework_travel_review: evidence["prework_travel_review"] === true,
      helper_travel_claim_cents:
        typeof travelClaim === "number" && Number.isFinite(travelClaim) ? travelClaim : null,
    },
    evidence_due_at: row.evidence_due_at,
    decision_due_at: row.decision_due_at,
    disputed_cents: row.disputed_cents,
    disputed_service_cents: row.disputed_service_cents,
    disputed_travel_cents: row.disputed_travel_cents,
    dispute_submitted_at: row.dispute_submitted_at,
    dispute_decision_due_at: row.dispute_decision_due_at,
    dispute_deadline_at: row.dispute_deadline_at,
    dispute_awarded_to: row.dispute_awarded_to,
    appeal_submitted_at: row.appeal_submitted_at,
    appeal_decision_due_at: row.appeal_decision_due_at,
    appeal_decided_at: row.appeal_decided_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
