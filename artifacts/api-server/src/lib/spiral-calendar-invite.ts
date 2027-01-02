/**
 * §11 item (2.10) Spirals scheduling, slice (vii) — calendar invites.
 *
 * A scheduled session can be added to the viewer's own calendar as a
 * standard .ics file generated server-side from the scheduled-session
 * record, so an edit or cancellation is reflected the next time the file
 * is downloaded (the file is the integration — no external calendar API).
 * Scheduled sessions carry no duration field, so the invite uses the
 * same one-hour window the lifecycle treats as the session's grace
 * window. This module is pure (no db / env imports) so it can be unit
 * tested directly.
 */

export const SPIRAL_SESSION_DURATION_MS = 60 * 60 * 1000;

export interface SpiralCalendarInviteInput {
  scheduledSessionId: number;
  circleId: number;
  title: string;
  description?: string | null;
  topic?: string | null;
  circleName?: string | null;
  hostName?: string | null;
  scheduledStartAt: Date;
  /** The live session id once the scheduled session has started. */
  startedSessionId?: number | null;
}

/** RFC 5545 UTC basic format: 20270101T180000Z */
export function formatIcsUtc(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Escape a TEXT value per RFC 5545 §3.3.11. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Fold a content line to at most 75 octets per RFC 5545 §3.1. */
export function foldIcsLine(line: string): string {
  if (Buffer.byteLength(line, "utf8") <= 75) return line;
  const parts: string[] = [];
  let current = "";
  for (const ch of line) {
    const candidate = current + ch;
    // Continuation lines carry a leading space inside the 75-octet budget.
    const limit = parts.length === 0 ? 75 : 74;
    if (Buffer.byteLength(candidate, "utf8") > limit) {
      parts.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function buildSpiralCalendarInvite(input: SpiralCalendarInviteInput, now: Date = new Date()): string {
  const start = input.scheduledStartAt;
  const end = new Date(start.getTime() + SPIRAL_SESSION_DURATION_MS);
  // Before start, the invite points at the scheduled-session discovery
  // surface; once started, at the canonical live Spiral room link.
  const url = input.startedSessionId != null
    ? `https://www.niakofa.com/audio-spiral/${input.startedSessionId}`
    : "https://www.niakofa.com/audio-spirals";
  const descriptionParts: string[] = [];
  if (input.description) descriptionParts.push(input.description);
  if (input.topic) descriptionParts.push(`Topic: ${input.topic}`);
  descriptionParts.push(
    input.circleName
      ? `A scheduled Spiral in ${input.circleName} on Niakofa. Open Niakofa when it starts to join live.`
      : "A scheduled Spiral on Niakofa. Open Niakofa when it starts to join live.",
  );
  if (input.hostName) descriptionParts.push(`Hosted by ${input.hostName}.`);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Niakofa//Spirals Scheduling//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:spiral-scheduled-${input.scheduledSessionId}@niakofa.com`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(input.title)}`,
    `DESCRIPTION:${escapeIcsText(descriptionParts.join("\n"))}`,
    `LOCATION:${escapeIcsText(input.circleName ? `Niakofa — ${input.circleName}` : "Niakofa")}`,
    `URL:${url}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}
