import { db, directMessageBlocksTable } from "@workspace/db";
import { and, eq, or, sql, type SQL } from "drizzle-orm";

/**
 * True when either account has blocked the other. Blocks are recorded for
 * direct messages, but the safety meaning is account-wide: a blocked pair
 * must not be matched into a help session (claim / help chain), where the
 * helper gains participant contact and matched location access.
 */
export async function isBlockedBetween(firstUserId: number, secondUserId: number): Promise<boolean> {
  const [block] = await db
    .select({ blocker_id: directMessageBlocksTable.blocker_id })
    .from(directMessageBlocksTable)
    .where(or(
      and(
        eq(directMessageBlocksTable.blocker_id, firstUserId),
        eq(directMessageBlocksTable.blocked_id, secondUserId),
      ),
      and(
        eq(directMessageBlocksTable.blocker_id, secondUserId),
        eq(directMessageBlocksTable.blocked_id, firstUserId),
      ),
    ))
    .limit(1);
  return Boolean(block);
}

/**
 * List-scope exclusion for request discovery: a non-participant must not
 * see a request whose requester (or assigned helper) is in a blocked pair
 * with them — discovery exposes name, avatar, description, and fuzzed
 * location, and claim/join are already barred for blocked pairs.
 * Participants always keep their own rows (a requester who blocked their
 * helper still sees the request); admins are exempted by the caller.
 * Column references are passed in so this module needs no requests import.
 */
export function blockedRequestDiscoveryExclusion(
  callerId: number,
  requesterIdColumn: SQL | unknown,
  helperIdColumn: SQL | unknown,
): SQL {
  return sql`(${requesterIdColumn} = ${callerId} OR ${helperIdColumn} = ${callerId} OR NOT EXISTS (
    SELECT 1 FROM ${directMessageBlocksTable}
    WHERE (${directMessageBlocksTable.blocker_id} = ${callerId}
      AND (${directMessageBlocksTable.blocked_id} = ${requesterIdColumn}
        OR ${directMessageBlocksTable.blocked_id} = ${helperIdColumn}))
      OR (${directMessageBlocksTable.blocked_id} = ${callerId}
      AND (${directMessageBlocksTable.blocker_id} = ${requesterIdColumn}
        OR ${directMessageBlocksTable.blocker_id} = ${helperIdColumn}))
  ))`;
}
