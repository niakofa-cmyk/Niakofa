/**
 * Public-interaction guard for gratitude posts.
 *
 * Only moderation-approved posts are public (see GET /gratitude). The
 * like and promote-to-story endpoints must enforce the same rule:
 * without it, a post held as "pending" (spam/link/phone-number screen)
 * could still collect likes with a live broadcast, and its author could
 * promote it into a public Griot story, bypassing moderation entirely.
 */
export function parseGratitudePostId(raw: string | string[] | undefined): number | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function isPublicGratitudePost(
  post: { moderation_status: string } | null | undefined,
): boolean {
  return post?.moderation_status === "approved";
}
