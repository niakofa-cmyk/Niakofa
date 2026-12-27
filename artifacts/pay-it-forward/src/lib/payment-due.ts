type PayableRequest = {
  requester_id: number;
  status: string;
  payment_type?: string | null;
  pay_it_forward_amount?: number | null;
  urgency?: string | null;
};

/**
 * Which payment prompt the viewer may need. Requester only.
 * "go_live": held until paid. "emergency": went live before checkout, so the
 * server (/stripe/payment-due) has the final say on whether money is owed.
 */
export function paymentPromptKind(
  request: PayableRequest | null | undefined,
  userId: number | null | undefined,
): "go_live" | "emergency" | null {
  if (!request || !userId || request.requester_id !== userId) return null;
  if (request.status === "pending_payment") return "go_live";
  const paidType = request.payment_type === "immediate" && (request.pay_it_forward_amount ?? 0) > 0;
  return paidType && request.urgency === "emergency" ? "emergency" : null;
}
