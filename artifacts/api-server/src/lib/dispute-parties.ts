/**
 * A dispute's counterparty is derived from the request's participants,
 * never taken from the client. Accepting a client-supplied against_user
 * let a participant file a dispute naming any third party (or themselves),
 * and the admin queue would present that person as the accused.
 */
export function resolveDisputeCounterparty(input: {
  openedBy: number;
  requesterId: number;
  helperId: number | null;
  claimedAgainstUser?: number;
}): { ok: true; againstUser: number | null } | { ok: false; error: string } {
  const { openedBy, requesterId, helperId, claimedAgainstUser } = input;
  if (openedBy !== requesterId && openedBy !== helperId) {
    return { ok: false, error: "You are not a participant in this request" };
  }
  const againstUser = openedBy === requesterId ? helperId : requesterId;
  if (claimedAgainstUser !== undefined && claimedAgainstUser !== againstUser) {
    return {
      ok: false,
      error: "A dispute can only be filed against the other participant in this request",
    };
  }
  return { ok: true, againstUser };
}
