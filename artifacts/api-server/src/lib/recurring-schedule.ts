// Next-fire computation for recurring request subscriptions.
//
// Hardened against values already stored in the DB: the create/update
// schemas used to accept a fractional day_of_week (z.number().min(0).max(6)
// allows 2.5), and the weekly correction loop `while (next.getDay() !==
// dayOfWeek)` then never terminated — hanging POST/PATCH /recurring and
// the scheduler worker that recomputes next_fire_at from stored rows.
// time_of_day "99:99" likewise passed the old \d{2}:\d{2} regex and
// setHours rolled it into a different day. Invalid stored values now
// degrade to "no specific weekday" / 09:00 instead of hanging or
// silently firing at the wrong time.

/** Valid 24-hour HH:MM (00:00–23:59) for recurring time_of_day input. */
export const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function validDayOfWeek(dayOfWeek: number | null | undefined): number | null {
  if (dayOfWeek == null) return null;
  if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) return null;
  return dayOfWeek;
}

export function computeNextFireAt(
  recurrence: string,
  dayOfWeek: number | null | undefined,
  timeOfDay: string,
  from: Date = new Date(),
): Date {
  const [hStr, mStr] = timeOfDay.split(":");
  const parsedH = parseInt(hStr ?? "", 10);
  const parsedM = parseInt(mStr ?? "", 10);
  const h = Number.isInteger(parsedH) && parsedH >= 0 && parsedH <= 23 ? parsedH : 9;
  const m = Number.isInteger(parsedM) && parsedM >= 0 && parsedM <= 59 ? parsedM : 0;
  const validDay = validDayOfWeek(dayOfWeek);

  const next = new Date(from);
  next.setSeconds(0, 0);
  next.setHours(h, m, 0, 0);

  if (next <= from) {
    if (recurrence === "daily") {
      next.setDate(next.getDate() + 1);
    } else if (recurrence === "weekly") {
      // Advance a full week, not 1 day — without this, a weekly recurrence
      // with no day_of_week set would effectively fire daily, since the
      // day-of-week correction loop below only runs when dayOfWeek is set.
      next.setDate(next.getDate() + 7);
    } else if (recurrence === "monthly") {
      next.setMonth(next.getMonth() + 1);
    }
  }

  if (recurrence === "weekly" && validDay != null) {
    while (next.getDay() !== validDay) {
      next.setDate(next.getDate() + 1);
    }
    if (next <= from) next.setDate(next.getDate() + 7);
  }

  return next;
}
