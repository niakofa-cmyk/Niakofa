import { toParticipantCancellationSettlement } from "../lib/cancellation-settlement-public";

describe("toParticipantCancellationSettlement", () => {
  const row = {
    id: 7,
    settlement_key: "cancel:secret-key",
    request_id: 42,
    actor: "requester",
    stage: "after_work_started",
    payment_type: "immediate",
    gross_cents: 5000,
    helper_payout_cents: 2000,
    requester_refund_cents: 3000,
    travel_reimbursement_cents: 0,
    verified_expense_cents: 0,
    completed_share: 0.4,
    helper_id: 11,
    requester_id: 12,
    reason: "private reason",
    evidence: {
      arrival_lat: 32.7555,
      arrival_lng: -97.3308,
      helper_evidence_note: "helper private note",
      travel_authorization_max_cents: 1000,
      prework_travel_review: true,
      helper_travel_claim_cents: 850,
    },
    stripe_refund_id: "re_secret",
    stripe_transfer_id: "tr_secret",
    travel_stripe_transfer_id: "tr_travel",
    travel_stripe_refund_id: "re_travel",
    status: "needs_review",
    notes: "admin internal note",
    evidence_due_at: "2026-12-29T00:00:00.000Z",
    evidence_closed_notified_at: null,
    reminder_due_at: "2026-12-28T00:00:00.000Z",
    reminder_sent_at: null,
    decision_due_at: "2027-01-05T00:00:00.000Z",
    disputed_cents: 500,
    disputed_service_cents: 500,
    disputed_travel_cents: 0,
    dispute_note: "requester private note",
    dispute_submitted_at: null,
    dispute_decision_due_at: null,
    dispute_deadline_at: null,
    dispute_deadline_notified_at: null,
    dispute_awarded_to: null,
    dispute_reversed_from_helper: false,
    dispute_finalized_at: null,
    appeal_submitted_at: null,
    appeal_decision_due_at: null,
    appeal_decided_at: null,
    created_at: "2026-12-27T00:00:00.000Z",
    updated_at: "2026-12-27T00:00:00.000Z",
  };

  it("never exposes Stripe ids, settlement key, notes, or exact arrival coordinates", () => {
    const view = toParticipantCancellationSettlement(row) as Record<string, unknown>;
    for (const key of [
      "settlement_key",
      "reason",
      "stripe_refund_id",
      "stripe_transfer_id",
      "travel_stripe_transfer_id",
      "travel_stripe_refund_id",
      "notes",
      "dispute_note",
      "reminder_due_at",
      "reminder_sent_at",
      "evidence_closed_notified_at",
      "dispute_deadline_notified_at",
      "dispute_reversed_from_helper",
      "dispute_finalized_at",
    ]) {
      expect(view).not.toHaveProperty(key);
    }
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("re_secret");
    expect(serialized).not.toContain("32.7555");
    expect(serialized).not.toContain("private note");
    expect(serialized).not.toContain("secret-key");
  });

  it("keeps amounts, deadlines, and only the evidence flags the UI reads", () => {
    const view = toParticipantCancellationSettlement(row);
    expect(view.helper_payout_cents).toBe(2000);
    expect(view.requester_refund_cents).toBe(3000);
    expect(view.disputed_cents).toBe(500);
    expect(view.stage).toBe("after_work_started");
    expect(view.evidence).toEqual({
      prework_travel_review: true,
      helper_travel_claim_cents: 850,
    });
  });

  it("tolerates a missing evidence blob", () => {
    const view = toParticipantCancellationSettlement({ ...row, evidence: null });
    expect(view.evidence).toEqual({
      prework_travel_review: false,
      helper_travel_claim_cents: null,
    });
  });
});
