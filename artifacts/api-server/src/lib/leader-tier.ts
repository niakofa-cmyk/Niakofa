import { and, eq } from "drizzle-orm";
import { db, hubCommunityLeadersTable } from "@workspace/db";
import { isFeatureEnabled } from "./launch-flags";

/**
 * While Griot Hubs are deferred, ignore a stored tier that the old hub-leader
 * bonus could have produced. The bonus was capped at score 90, so it could only
 * reach "verified" or "trusted". The stored column is never changed.
 */
export async function tierHistoryWithoutLeaderBonus(
  userId: number,
  stored: string | null,
): Promise<string | null> {
  if (isFeatureEnabled("DIASPORA") || (stored !== "verified" && stored !== "trusted")) return stored;
  const [leader] = await db.select({ approved: hubCommunityLeadersTable.approved })
    .from(hubCommunityLeadersTable)
    .where(and(eq(hubCommunityLeadersTable.user_id, userId), eq(hubCommunityLeadersTable.approved, true)))
    .limit(1);
  return leader ? "member" : stored;
}
