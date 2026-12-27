export type ExchangeConfirmationState = {
  buyer_confirmed_at?: string | null;
  seller_confirmed_at?: string | null;
  buyer_name?: string | null;
  seller_name?: string | null;
};

/** Label naming who still needs to confirm, or null when not exactly one side has confirmed. */
export function exchangeWaitingConfirmationLabel(request: ExchangeConfirmationState): string | null {
  const buyerConfirmed = Boolean(request.buyer_confirmed_at);
  const sellerConfirmed = Boolean(request.seller_confirmed_at);
  if (buyerConfirmed === sellerConfirmed) return null;
  if (buyerConfirmed) {
    const who = request.seller_name?.trim() ? `${request.seller_name.trim()} (post owner)` : "the post owner";
    return `The responder has confirmed the handoff. Waiting for ${who} to confirm.`;
  }
  const who = request.buyer_name?.trim() ? `${request.buyer_name.trim()} (responder)` : "the responder";
  return `The post owner has confirmed the handoff. Waiting for ${who} to confirm.`;
}
