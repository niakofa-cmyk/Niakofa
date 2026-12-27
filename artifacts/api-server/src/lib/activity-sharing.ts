import { db, userSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

// ── Activity sharing ─────────────────────────────────────────────────────────
// The "Activity sharing" privacy toggle (privacy_activity_sharing) promises
// "Show recent help activity on your public profile". The helper profile's
// Recent Helps section reads GET /requests?helper_id=<id>&status=completed,
// but nothing checked the toggle, so turning it off changed nothing — anyone
// signed in could still list another helper's completed helps. These helpers
// decide when that completed-activity listing must be withheld. Aggregate
// reliability stats (trust/help count) on the public profile are separate
// signals and are not governed by this toggle.

/**
 * Pure decision (unit-tested): withhold a completed-activity listing only
 * when it targets another user's activity, the caller is not an admin, and
 * that user turned activity sharing off. Self-queries (dashboard/history),
 * admins, non-completed statuses (active coordination), and users who never
 * touched the toggle (no settings row / null) all pass through.
 */
export function shouldHideCompletedActivity(args: {
  helperId: number | null;
  callerId: number;
  callerIsAdmin: boolean;
  status: string | undefined;
  activitySharing: boolean | null | undefined;
}): boolean {
  if (args.helperId === null) return false;
  if (args.status !== "completed") return false;
  if (args.helperId === args.callerId) return false;
  if (args.callerIsAdmin) return false;
  return args.activitySharing === false;
}

/** Fetch the target helper's activity-sharing setting and apply the decision. */
export async function isCompletedActivityHidden(args: {
  helperId: number | null;
  callerId: number;
  callerIsAdmin: boolean;
  status: string | undefined;
}): Promise<boolean> {
  // Cheap exits first so ordinary browse/self queries skip the extra read.
  if (
    args.helperId === null ||
    args.status !== "completed" ||
    args.helperId === args.callerId ||
    args.callerIsAdmin
  ) {
    return false;
  }
  const [settings] = await db
    .select({ privacy_activity_sharing: userSettingsTable.privacy_activity_sharing })
    .from(userSettingsTable)
    .where(eq(userSettingsTable.user_id, args.helperId))
    .limit(1);
  return shouldHideCompletedActivity({
    ...args,
    activitySharing: settings?.privacy_activity_sharing,
  });
}
