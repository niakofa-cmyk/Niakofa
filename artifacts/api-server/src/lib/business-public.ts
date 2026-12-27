/**
 * Member-facing view of a business and its member list.
 *
 * The raw businesses row carries stripe_customer_id, which no member
 * (owner or staff) needs client-side — it was returned by create, mine,
 * detail, and update responses. Admin routes keep the full row.
 *
 * The member list handed every active member (including staff) every
 * other member's email address. Emails are only needed by the owner
 * managing the team (and each member for themselves), so staff see
 * names/roles/status only. spending_cap_cents is likewise owner/self
 * only; it is included now because the owner's cap editor reads it and
 * the route never returned it, so the editor always opened blank.
 */
export function toPublicBusiness<T extends Record<string, unknown>>(
  row: T,
): Record<string, unknown> {
  const { stripe_customer_id: _stripeCustomerId, ...rest } = row;
  return rest;
}

export interface BusinessMemberViewInput {
  user_id: number;
  email: string | null;
  spending_cap_cents?: number | null;
  [key: string]: unknown;
}

export function toBusinessMemberView<T extends BusinessMemberViewInput>(
  member: T,
  viewer: { userId: number; role: string },
): Record<string, unknown> {
  const canSeePrivate = viewer.role === "owner" || viewer.userId === member.user_id;
  if (canSeePrivate) return { ...member };
  const { email: _email, spending_cap_cents: _cap, ...rest } = member;
  return { ...rest, email: null, spending_cap_cents: null };
}
