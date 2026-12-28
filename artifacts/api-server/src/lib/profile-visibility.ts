import { db, userSettingsTable, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isActiveApprovedAdmin } from "./admin-standing";
import { isApprovedWsActor, type WsActorStanding } from "./ws-actor-standing";

// ── Profile visibility ───────────────────────────────────────────────────────
// The "Profile discoverable" privacy toggle (privacy_profile_visible)
// promises "Others can find your profile when searching for helpers".
// GET /users/:id/public enforces it, but the helper surfaces did not:
// GET /helpers/online listed a hidden helper's name/avatar/live position to
// anyone searching helpers, and GET /helpers/:id returned the same profile
// card the public endpoint withholds. These helpers close that gap. The
// direct profile lookups (GET /users/:id/public, GET /users/handle/:username)
// additionally must not resolve accounts that are not live members:
// pending/denied approval, suspended, or pending deletion. Admins bypass
// only the discoverability toggle (they have admin endpoints for the rest);
// the owner always resolves their own handle (profile-save check).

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

export interface ProfileLookupTarget {
  id: number;
  approval_status: string | null | undefined;
  is_suspended: boolean | null | undefined;
  deletion_status: string | null | undefined;
}

/**
 * Pure decision (unit-tested) for direct profile lookups: hide (generic
 * 404, existence unconfirmed) when the target is another user and either
 * the account is not a live approved member — approval not "approved",
 * suspended, or deletion_status not "active" — or discoverability is off
 * and the caller is not an admin. Self always resolves.
 */
export function shouldHideProfileLookup(args: {
  target: ProfileLookupTarget;
  callerId: number | undefined;
  callerIsAdmin: boolean;
  profileVisible: boolean | null | undefined;
  /** Caller standing; undefined = not checked (legacy pure calls). */
  callerStanding?: WsActorStanding | null;
}): boolean {
  if (args.target.id === args.callerId) return false;
  // Discovery is approved-only like helpers/online, hub feed, and Spiral
  // discovery: a pending/denied/suspended caller must not enumerate other
  // members' names, cities, bios, or background-check status by id/handle.
  // Self-lookup above stays open (profile-save handle check).
  if (args.callerStanding !== undefined && !isApprovedWsActor(args.callerStanding)) return true;
  if (
    args.target.approval_status !== "approved" ||
    args.target.is_suspended === true ||
    args.target.deletion_status !== "active"
  ) {
    return true;
  }
  if (args.callerIsAdmin) return false;
  return args.profileVisible === false;
}

/** Fetch visibility + caller-admin state only when needed, then decide. */
export async function isProfileLookupHidden(args: {
  target: ProfileLookupTarget;
  callerId: number | undefined;
}): Promise<boolean> {
  if (args.target.id === args.callerId) return false;
  // Lifecycle-hidden accounts need no extra queries.
  if (shouldHideProfileLookup({ ...args, callerIsAdmin: true, profileVisible: true })) {
    return true;
  }
  const [caller] = args.callerId
    ? await db
        .select({
          is_admin: usersTable.is_admin,
          approval_status: usersTable.approval_status,
          is_suspended: usersTable.is_suspended,
          trust_score: usersTable.trust_score,
          deletion_status: usersTable.deletion_status,
        })
        .from(usersTable)
        .where(eq(usersTable.id, args.callerId))
        .limit(1)
    : [undefined];
  const callerStanding = caller ?? null;
  if (!isApprovedWsActor(callerStanding)) return true;
  const [settings] = await db
    .select({ privacy_profile_visible: userSettingsTable.privacy_profile_visible })
    .from(userSettingsTable)
    .where(eq(userSettingsTable.user_id, args.target.id))
    .limit(1);
  return shouldHideProfileLookup({
    ...args,
    callerIsAdmin: isActiveApprovedAdmin(caller),
    profileVisible: settings?.privacy_profile_visible,
    callerStanding,
  });
}
