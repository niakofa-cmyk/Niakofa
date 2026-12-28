import { db, directMessageBlocksTable } from "@workspace/db";
import { and, eq, or } from "drizzle-orm";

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
