import { usersTable } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";

/**
 * Discovery-scope Exchange seller standing.
 *
 * An Exchange listing row stays "active" + moderation "approved" when its
 * seller is later denied, suspended, banned (trust_score <= -1), or queued
 * for deletion — moderation flips the account, not the listing. Pickup
 * creation already re-checks both accounts at match time
 * (exchangeAccountsAreActive), and the Sparks feed already filters seller
 * approval/suspension, but the listing discovery reads (GET
 * /community/exchange/listings and /listings/:id) had no seller-standing
 * check at all: a removed account's listings — title, description, seller
 * name/avatar, neighborhood, pickup notes, media — stayed public to every
 * approved browser, advertising a pickup that can never be completed.
 *
 * This mirrors discoverableRequesterCondition for help requests: a listing
 * is discoverable only while its seller is an approved actor in good
 * standing (isApprovedWsActor). The seller's own views (mine list, owner
 * detail) are exempt at the call site, never here.
 */
export function discoverableSellerCondition(
  sellerIdColumn: SQL | unknown,
): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${usersTable}
    WHERE ${usersTable.id} = ${sellerIdColumn}
      AND ${usersTable.approval_status} = 'approved'
      AND ${usersTable.is_suspended} = false
      AND (${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1)
      AND (${usersTable.deletion_status} IS NULL OR ${usersTable.deletion_status} = 'active')
  )`;
}

export interface SellerStanding {
  approval_status: string | null;
  is_suspended: boolean | null;
  trust_score: number | null;
  deletion_status: string | null;
}

/**
 * Single-seller standing check for the listing detail read. Fail closed:
 * a missing seller row (or a lookup the caller could not complete) means
 * the listing is not discoverable by non-owners.
 */
export function sellerStandingAllowsDiscovery(
  seller: SellerStanding | null | undefined,
): boolean {
  if (!seller) return false;
  if (seller.approval_status !== "approved") return false;
  if (seller.is_suspended) return false;
  if (seller.trust_score !== null && seller.trust_score !== undefined && seller.trust_score <= -1) return false;
  if (seller.deletion_status && seller.deletion_status !== "active") return false;
  return true;
}
