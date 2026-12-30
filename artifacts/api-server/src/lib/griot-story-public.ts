/**
 * Griot story location/identity privacy.
 *
 * A published public story is heritage content, not a location beacon:
 * its stored lat/lng is the exact place the author pinned, and author_id
 * is a direct account identifier. The public feed route is
 * unauthenticated, and the detail route serves any caller once a story
 * is published + public, so both must hand non-privileged viewers only
 * coarse (~1km, 2-decimal) coordinates and no author_id / internal
 * moderation reason. The author and platform admins keep the exact row.
 * The Globe UI only needs lat/lng to match a story to a hub within
 * ~2 degrees, which coarse coordinates still satisfy.
 */
export function coarseGriotCoordinate(value: number | null | undefined): number | null {
  return value == null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;
}

type GriotStoryRow = {
  author_id?: number | null;
  lat?: number | null;
  lng?: number | null;
  moderation_reason?: string | null;
  [key: string]: unknown;
};

export function serializeGriotStoryPublic<T extends GriotStoryRow>(
  story: T,
): Omit<T, "author_id" | "moderation_reason"> {
  const { author_id: _authorId, moderation_reason: _moderationReason, ...rest } = story;
  return {
    ...rest,
    lat: coarseGriotCoordinate(story.lat),
    lng: coarseGriotCoordinate(story.lng),
  } as Omit<T, "author_id" | "moderation_reason">;
}

export function serializeGriotStoryForViewer<T extends GriotStoryRow>(
  story: T,
  viewerId: number | null | undefined,
  isAdmin = false,
): T | Omit<T, "author_id" | "moderation_reason"> {
  const privileged = isAdmin || (viewerId != null && story.author_id === viewerId);
  return privileged ? story : serializeGriotStoryPublic(story);
}
