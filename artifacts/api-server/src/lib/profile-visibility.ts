import { db, userSettingsTable, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";

// ── Profile visibility ───────────────────────────────────────────────────────
// The "Profile discoverable" privacy toggle (privacy_profile_visible)
// promises "Others can find your profile when searching for helpers".
// GET /users/:id/public enforces it, but the helper surfaces did not:
// GET /helpers/online listed a hidden helper's name/avatar/live position to
// anyone searching helpers, and GET /helpers/:id returned the same profile
// card the public endpoint withholds. These helpers close that gap.

/**
 * Pure decision (unit-tested): hide a helper profile only when it targets
 * another user, the caller is not an admin, and that user turned profile
 * discoverability off. Self-views, admins, and users who never touched the
 * toggle (no settings row / null) all pass through.
 */
export function shouldHideHelperProfile(args: {
  helperId: number;
  callerId: number | undefined;
  callerIsAdmin: boolean;
  profileVisible: boolean | null | undefined;
}): boolean {
  if (args.helperId === args.callerId) return false;
  if (args.callerIsAdmin) return false;
  return args.profileVisible === false;
}

/** Fetch the target helper's visibility setting and apply the decision. */
export async function isHelperProfileHidden(args: {
  helperId: number;
  callerId: number | undefined;
}): Promise<boolean> {
  if (args.helperId === args.callerId) return false;
  const [settings] = await db
    .select({ privacy_profile_visible: userSettingsTable.privacy_profile_visible })
    .from(userSettingsTable)
    .where(eq(userSettingsTable.user_id, args.helperId))
    .limit(1);
  if (settings?.privacy_profile_visible !== false) return false;
  const [caller] = args.callerId
    ? await db
        .select({ is_admin: usersTable.is_admin })
        .from(usersTable)
        .where(eq(usersTable.id, args.callerId))
        .limit(1)
    : [undefined];
  return shouldHideHelperProfile({
    ...args,
    callerIsAdmin: caller?.is_admin === true,
    profileVisible: settings.privacy_profile_visible,
  });
}
