import { isApprovedWsActor, type WsActorStanding } from "./ws-actor-standing";

/**
 * Read scope for GET /requests and GET /requests/:id.
 *
 * Creating/claiming a request and every participant power already require
 * an approved account, and the nearby feed (requireAuth + requireApproved)
 * only ever shows open, moderation-approved requests to approved members.
 * The authenticated list/detail reads mounted requireAuth only, so a
 * pending/denied/suspended account could enumerate requests in every
 * status (completed/cancelled included) with requester and helper names,
 * descriptions, and fuzzed coordinates — far beyond the nearby feed.
 * Non-approved callers keep access to requests they are a participant in
 * (exit, safety, and repayment paths depend on it); discovery of other
 * members' requests is approved-only, like profile lookups.
 */
export type RequestListScope = "admin" | "discovery" | "participant-only";

export function requestListScope(
  caller: WsActorStanding | null | undefined,
  callerIsAdmin: boolean,
): RequestListScope {
  if (callerIsAdmin) return "admin";
  return isApprovedWsActor(caller) ? "discovery" : "participant-only";
}

export function canReadRequestDetail(input: {
  caller: WsActorStanding | null | undefined;
  isParticipant: boolean;
  isAdmin: boolean;
}): boolean {
  if (input.isParticipant || input.isAdmin) return true;
  return isApprovedWsActor(input.caller);
}
