import { db, userSettingsTable } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";

// ── Anonymous giving ─────────────────────────────────────────────────────────
// The "Anonymous giving" privacy toggle (privacy_anonymous_giving) promises
// "Niakofa contributions appear as anonymous". The leaderboard enforces it
// (routes/leaderboard.ts), but gratitude posts still named the helper in the
// public Community feed, the hub feed, and the live new_gratitude broadcast —
// a single thank-you post undid the toggle. These helpers mask the helper
// identity on any gratitude-shaped record before it leaves the server.
// The post author is NOT masked: they chose to publish the thank-you.

export type GratitudeHelperFields = {
  helper_id?: number | null;
  helper_name?: string | null;
};

/** IDs from `ids` whose owners opted into anonymous giving. */
export async function fetchAnonymousGiverIds(
  ids: Array<number | null | undefined>,
): Promise<Set<number>> {
  const unique = [...new Set(ids.filter((id): id is number => typeof id === "number"))];
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ user_id: userSettingsTable.user_id })
    .from(userSettingsTable)
    .where(
      and(
        inArray(userSettingsTable.user_id, unique),
        eq(userSettingsTable.privacy_anonymous_giving, true),
      ),
    );
  return new Set(rows.map((row) => row.user_id));
}

/**
 * Pure masking step (unit-tested): if the post's helper opted into anonymous
 * giving, replace the name with "Anonymous" and drop helper_id so the post
 * can't be traced back to their profile. Other posts pass through unchanged.
 */
export function maskAnonymousHelper<T extends GratitudeHelperFields>(
  post: T,
  anonymousIds: ReadonlySet<number>,
): T {
  if (post.helper_id == null || !anonymousIds.has(post.helper_id)) return post;
  return { ...post, helper_id: null, helper_name: "Anonymous" };
}

/** Fetch anonymous-giver settings for a batch of posts and mask them. */
export async function maskAnonymousHelpers<T extends GratitudeHelperFields>(
  posts: T[],
): Promise<T[]> {
  const anonymousIds = await fetchAnonymousGiverIds(posts.map((p) => p.helper_id));
  if (anonymousIds.size === 0) return posts;
  return posts.map((post) => maskAnonymousHelper(post, anonymousIds));
}
