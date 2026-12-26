/**
 * Human-readable rendering of civic_resources.open_hours.
 *
 * The column stores a JSON weekly schedule keyed by 3-letter day
 * ({"mon":"09:00-17:00","sun":null}); rendering it directly leaked raw
 * JSON into the Resources list. Group consecutive days sharing a range
 * (Mon–Fri), format times as 12-hour, omit closed days, and return null
 * for missing/malformed data so callers can hide the row entirely.
 */

const DAYS = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
] as const;

function formatTime(value: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  const suffix = hour < 12 ? "AM" : "PM";
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return minute === 0 ? `${hour12} ${suffix}` : `${hour12}:${match[2]} ${suffix}`;
}

function formatRange(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const [start, end] = value.split("-");
  const startLabel = start ? formatTime(start) : null;
  const endLabel = end ? formatTime(end) : null;
  if (!startLabel || !endLabel) return null;
  return `${startLabel}–${endLabel}`;
}

export function formatOpenHours(openHours: string | null | undefined): string | null {
  if (!openHours) return null;
  let schedule: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(openHours);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    schedule = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const parts: string[] = [];
  let runStart: number | null = null;
  let runRange: string | null = null;

  const flush = (endIndex: number) => {
    if (runStart === null || !runRange) return;
    const label =
      runStart === endIndex ? DAYS[runStart][1] : `${DAYS[runStart][1]}–${DAYS[endIndex][1]}`;
    parts.push(`${label} ${runRange}`);
    runStart = null;
    runRange = null;
  };

  DAYS.forEach(([key], index) => {
    const range = formatRange(schedule[key]);
    if (range && range === runRange) return; // extend current run
    flush(index - 1);
    if (range) {
      runStart = index;
      runRange = range;
    }
  });
  flush(DAYS.length - 1);

  return parts.length > 0 ? parts.join(" · ") : null;
}
