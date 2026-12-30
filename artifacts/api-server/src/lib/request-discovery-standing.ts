import { usersTable } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";

/**
 * Discovery-scope requester standing condition.
 *
 * A request row stays "open" when its requester is later denied,
 * suspended, banned (trust_score <= -1), or queued for deletion —
 * moderation flips the account, not the request. Claim/join already
 * re-check the requester's standing at match time
 * (requesterStandingAllowsMatch in routes/requests.ts), but the
 * discovery reads (GET /requests list, GET /requests/nearby) still
 * surfaced those requests — title, description, requester name/avatar,
 * and fuzzed location — to everyone browsing, advertising work that
 * can never be claimed and keeping a removed account's content public.
 *
 * This condition keeps a request discoverable only while its requester
 * is an approved actor in good standing, mirroring isApprovedWsActor.
 * Callers that must preserve participant access (the authenticated
 * list) OR this condition with a participant exemption; admins and
 * participants are handled at the call site, never here.
 */
export function discoverableRequesterCondition(
  requesterIdColumn: SQL | unknown,
): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${usersTable}
    WHERE ${usersTable.id} = ${requesterIdColumn}
      AND ${usersTable.approval_status} = 'approved'
      AND ${usersTable.is_suspended} = false
      AND (${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1)
      AND (${usersTable.deletion_status} IS NULL OR ${usersTable.deletion_status} = 'active')
  )`;
}
