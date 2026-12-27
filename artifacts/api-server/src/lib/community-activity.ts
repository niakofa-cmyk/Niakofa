/**
 * Recipient selection for "Community activity feed" alerts.
 *
 * The notif_community_activity opt-in existed in Settings/Profile and in
 * the push preference gate, but nothing ever sent a "community"
 * notification, so the toggle did nothing. Approved gratitude posts are
 * the public Community feed's activity; opted-in members (never the
 * author) get one alert per post, capped so one post cannot fan out
 * unboundedly. The push gate in routes/push.ts re-checks the opt-in and
 * the optional-notification pause before anything is delivered.
 */

export const COMMUNITY_ACTIVITY_MAX_RECIPIENTS = 100;

export function selectCommunityActivityRecipients(
  candidateIds: number[],
  authorId: number,
): number[] {
  const seen = new Set<number>();
  const recipients: number[] = [];
  for (const id of candidateIds) {
    if (id === authorId || seen.has(id)) continue;
    seen.add(id);
    recipients.push(id);
    if (recipients.length >= COMMUNITY_ACTIVITY_MAX_RECIPIENTS) break;
  }
  return recipients;
}

/** One-line push body from a public (already anonymous-masked) post. */
export function communityActivityBody(authorName: string, message: string): string {
  const snippet = message.replace(/\s+/g, " ").trim();
  const clipped = snippet.length > 120 ? `${snippet.slice(0, 117)}…` : snippet;
  return `${authorName} shared gratitude: ${clipped}`;
}
