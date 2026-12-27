import { moderateRequestText } from "./post-moderation";

/**
 * Message moderation — hold-only-flagged model (approved 2026-12-27).
 *
 * Normal messages go live immediately. Soft signals (spam/caps/links) go
 * live flagged as "pending" for admin review. Severe signals (illegal
 * service / blocked content) are "held": visible only to the sender and
 * admins, never delivered, broadcast, or notified to the recipient until
 * an admin approves. Admin rejection keeps the row for audit ("rejected"),
 * still sender/admin visible only. Held messages are never auto-published.
 */
export type MessageModerationStatus = "approved" | "pending" | "held" | "rejected";

export interface MessageModerationResult {
  status: MessageModerationStatus;
  reason: string | null;
  held: boolean;
}

export const HELD_MESSAGE_NOTICE =
  "This message was held for review and has not been delivered. " +
  "Niakofa connects independent neighbors and Helpers; it is not an emergency, " +
  "medical, or legal service — call 911 in an emergency. Messages must be lawful " +
  "and safe, and must never request credentials, payment outside Niakofa, or " +
  "personal data. Flagged messages may be held, reviewed, and appealed; " +
  "screening is not a guarantee of safety.";

export function moderateMessageText(body: string): MessageModerationResult {
  const trimmed = body.trim();
  if (!trimmed) return { status: "approved", reason: null, held: false };
  const result = moderateRequestText("", trimmed);
  if (result.hold) {
    return { status: "held", reason: result.reason, held: true };
  }
  if (result.status === "pending") {
    // Soft flag: live, but queued for admin review.
    return { status: "pending", reason: result.reason, held: false };
  }
  return { status: "approved", reason: null, held: false };
}

/** Held/rejected messages are private to sender + admins. */
export function isMessageVisibleTo(
  row: { moderation_status: string; sender_id: number | null },
  viewerId: number,
  isAdmin = false,
): boolean {
  if (row.moderation_status === "held" || row.moderation_status === "rejected") {
    return isAdmin || row.sender_id === viewerId;
  }
  return true;
}

export const MESSAGE_KINDS = ["direct", "request", "hub"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export function isMessageKind(value: unknown): value is MessageKind {
  return typeof value === "string" && (MESSAGE_KINDS as readonly string[]).includes(value);
}
