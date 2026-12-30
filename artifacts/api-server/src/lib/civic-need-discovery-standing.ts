import { usersTable } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";

/**
 * Discovery-scope civic-need poster standing.
 *
 * A civic need row stays "open" when the sponsor account that posted it is
 * later denied, suspended, banned (trust_score <= -1), or queued for
 * deletion — moderation flips the account, not the need. The claim route
 * already bars blocked pairs and re-checks jurisdiction, and the browse /
 * nearby lists already exclude blocked pairs, but neither re-checked the
 * poster's standing: a removed sponsor's needs — title, description,
 * sponsor entity, coarse location — stayed discoverable and claimable,
 * matching a helper into paid work whose completion invoices a sponsor
 * account that is no longer in good standing. Help requests and Exchange
 * listings already apply this exact bar to their discovery + claim paths
 * (discoverableRequesterCondition, discoverableSellerCondition).
 *
 * This mirrors those conditions: a need is discoverable only while its
 * poster is an approved actor in good standing (isApprovedWsActor).
 * Participants (poster, sponsor account, claimer) are exempt at the call
 * site, never here, so work already claimed can still be read/completed.
 */
export function discoverableCivicPosterCondition(
  posterIdColumn: SQL | unknown,
): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${usersTable}
    WHERE ${usersTable.id} = ${posterIdColumn}
      AND ${usersTable.approval_status} = 'approved'
      AND ${usersTable.is_suspended} = false
      AND (${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1)
      AND (${usersTable.deletion_status} IS NULL OR ${usersTable.deletion_status} = 'active')
  )`;
}

export interface CivicPosterStanding {
  approval_status: string | null;
  is_suspended: boolean | null;
  trust_score: number | null;
  deletion_status: string | null;
}

/**
 * Single-poster standing check for the civic-need detail read and the
 * claim bar. Fail closed: a missing poster row (or a lookup the caller
 * could not complete) means the need is not discoverable/claimable by
 * non-participants.
 */
export function civicPosterStandingAllowsDiscovery(
  poster: CivicPosterStanding | null | undefined,
): boolean {
  if (!poster) return false;
  if (poster.approval_status !== "approved") return false;
  if (poster.is_suspended) return false;
  if (poster.trust_score !== null && poster.trust_score !== undefined && poster.trust_score <= -1) return false;
  if (poster.deletion_status && poster.deletion_status !== "active") return false;
  return true;
}
