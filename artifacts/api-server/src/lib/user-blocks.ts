import { db, directMessageBlocksTable } from "@workspace/db";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";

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

/**
 * List-scope exclusion for authored content (e.g. Story comments): a viewer
 * must not see content whose author is in a blocked pair with them, even on
 * a third party's Story — viewerCanReadStory only bars the Story author.
 * The viewer's own content always stays visible. Column reference is passed
 * in so this module needs no content-table import.
 */
export function blockedAuthorExclusion(
  callerId: number,
  authorIdColumn: SQL | unknown,
): SQL {
  return sql`(${authorIdColumn} = ${callerId} OR NOT EXISTS (
    SELECT 1 FROM ${directMessageBlocksTable}
    WHERE (${directMessageBlocksTable.blocker_id} = ${callerId}
      AND ${directMessageBlocksTable.blocked_id} = ${authorIdColumn})
      OR (${directMessageBlocksTable.blocked_id} = ${callerId}
      AND ${directMessageBlocksTable.blocker_id} = ${authorIdColumn})
  ))`;
}

/**
 * List-scope exclusion for civic needs: claim already bars a blocked pair
 * (checked against both the poster and the sponsor account), so the browse
 * and nearby dispatch lists must not expose that need's title, description,
 * sponsor entity, or coarse coordinates to the blocked counterpart either.
 * Participants keep their rows: the poster, the sponsor account, and the
 * claimer (who may need the claimed/completed row to finish the work).
 * Null poster/sponsor/claimer columns never match a block row.
 */
export function blockedCivicNeedExclusion(
  callerId: number,
  postedByIdColumn: SQL | unknown,
  sponsorUserIdColumn: SQL | unknown,
  claimedByIdColumn: SQL | unknown,
): SQL {
  return sql`(${postedByIdColumn} = ${callerId} OR ${sponsorUserIdColumn} = ${callerId} OR ${claimedByIdColumn} = ${callerId} OR NOT EXISTS (
    SELECT 1 FROM ${directMessageBlocksTable}
    WHERE (${directMessageBlocksTable.blocker_id} = ${callerId}
      AND (${directMessageBlocksTable.blocked_id} = ${postedByIdColumn}
        OR ${directMessageBlocksTable.blocked_id} = ${sponsorUserIdColumn}))
      OR (${directMessageBlocksTable.blocked_id} = ${callerId}
      AND (${directMessageBlocksTable.blocker_id} = ${postedByIdColumn}
        OR ${directMessageBlocksTable.blocker_id} = ${sponsorUserIdColumn}))
  ))`;
}

/**
 * Which of `userIds` are in a blocked pair (either direction) with any of
 * `counterpartIds`. Used to keep request alerts/broadcasts away from
 * blocked non-participants: claim/join and discovery already bar blocked
 * pairs, so a push, emergency email, or realtime frame carrying the
 * request title/description would defeat the block. Counterparts
 * themselves are never returned (participants keep their own request).
 * Throws on lookup failure so callers can fail closed.
 */
export async function blockedUserIdsAgainst(
  userIds: number[],
  counterpartIds: number[],
): Promise<Set<number>> {
  const counterparts = [...new Set(counterpartIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  const counterpartSet = new Set(counterparts);
  const users = [...new Set(userIds.filter(
    (id) => Number.isSafeInteger(id) && id > 0 && !counterpartSet.has(id),
  ))];
  if (users.length === 0 || counterparts.length === 0) return new Set();
  const rows = await db
    .select({
      blocker_id: directMessageBlocksTable.blocker_id,
      blocked_id: directMessageBlocksTable.blocked_id,
    })
    .from(directMessageBlocksTable)
    .where(or(
      and(
        inArray(directMessageBlocksTable.blocker_id, users),
        inArray(directMessageBlocksTable.blocked_id, counterparts),
      ),
      and(
        inArray(directMessageBlocksTable.blocked_id, users),
        inArray(directMessageBlocksTable.blocker_id, counterparts),
      ),
    ));
  return blockedIdsFromBlockRows(rows, users, counterparts);
}

/**
 * Pure either-direction interpretation of block rows: a user is blocked
 * against a counterpart whether the user blocked the counterpart or the
 * counterpart blocked the user. Counterparts themselves are never
 * returned. Exported so runtime tests can seed both directions and
 * catch a one-direction filtering regression.
 */
export function blockedIdsFromBlockRows(
  rows: { blocker_id: number; blocked_id: number }[],
  userIds: number[],
  counterpartIds: number[],
): Set<number> {
  const counterpartSet = new Set(counterpartIds);
  const userSet = new Set(userIds.filter((id) => !counterpartSet.has(id)));
  const blocked = new Set<number>();
  for (const row of rows) {
    if (userSet.has(row.blocker_id) && counterpartSet.has(row.blocked_id)) {
      blocked.add(row.blocker_id);
    }
    if (userSet.has(row.blocked_id) && counterpartSet.has(row.blocker_id)) {
      blocked.add(row.blocked_id);
    }
  }
  return blocked;
}

/**
 * Row-scope blocked-pair filter: drop rows whose owning user is in the
 * blocked set. Rows with no owning user (e.g. a left-join miss) carry no
 * identity and stay. Pure; exported for tests.
 */
export function filterOutBlockedRows<T>(
  rows: readonly T[],
  rowUserId: (row: T) => number | null | undefined,
  blockedIds: ReadonlySet<number>,
): T[] {
  return rows.filter((row) => {
    const id = rowUserId(row);
    return id == null || !blockedIds.has(id);
  });
}

/**
 * Per-counterpart view of blockedIdsFromBlockRows: for each counterpart,
 * which of `userIds` are in a blocked pair with them. Used when one shared
 * payload must be filtered differently per recipient (e.g. the leaderboard
 * broadcast), where a single union set would over-hide for everyone.
 * Counterparts never appear in their own set. Pure; exported for tests.
 */
export function blockedIdsPerCounterpartFromRows(
  rows: { blocker_id: number; blocked_id: number }[],
  userIds: number[],
  counterpartIds: number[],
): Map<number, Set<number>> {
  const perCounterpart = new Map<number, Set<number>>();
  for (const counterpartId of new Set(counterpartIds)) {
    perCounterpart.set(counterpartId, blockedIdsFromBlockRows(rows, userIds, [counterpartId]));
  }
  return perCounterpart;
}

/**
 * One-query version of blockedIdsPerCounterpartFromRows: fetches every
 * block row between `userIds` and `counterpartIds` (either direction) and
 * groups the blocked user ids by counterpart. Throws on lookup failure so
 * callers can fail closed.
 */
export async function blockedUserIdsPerCounterpart(
  userIds: number[],
  counterpartIds: number[],
): Promise<Map<number, Set<number>>> {
  const counterparts = [...new Set(counterpartIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  const counterpartSet = new Set(counterparts);
  const users = [...new Set(userIds.filter(
    (id) => Number.isSafeInteger(id) && id > 0 && !counterpartSet.has(id),
  ))];
  const perCounterpart = new Map<number, Set<number>>(counterparts.map((id) => [id, new Set<number>()]));
  if (users.length === 0 || counterparts.length === 0) return perCounterpart;
  const rows = await db
    .select({
      blocker_id: directMessageBlocksTable.blocker_id,
      blocked_id: directMessageBlocksTable.blocked_id,
    })
    .from(directMessageBlocksTable)
    .where(or(
      and(
        inArray(directMessageBlocksTable.blocker_id, users),
        inArray(directMessageBlocksTable.blocked_id, counterparts),
      ),
      and(
        inArray(directMessageBlocksTable.blocked_id, users),
        inArray(directMessageBlocksTable.blocker_id, counterparts),
      ),
    ));
  return blockedIdsPerCounterpartFromRows(rows, users, counterparts);
}

/**
 * The other participant in a request thread, or null when the caller is not
 * a participant (admin oversight) or no helper is assigned yet. Request-chat
 * sends use this for the blocked-pair check: claim/join bar blocked pairs
 * from matching, but a pair matched before either side blocked the other
 * could still message (text and attachments) through the request thread,
 * defeating the block that direct messages and Exchange already enforce.
 * Reading history stays open so either side keeps evidence of the session.
 */
export function requestChatCounterpartId(
  callerId: number,
  requesterId: number,
  helperId: number | null,
): number | null {
  if (callerId === requesterId) return helperId;
  if (helperId !== null && callerId === helperId) return requesterId;
  return null;
}
