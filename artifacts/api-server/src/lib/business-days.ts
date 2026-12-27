export const CANCELLATION_BUSINESS_TIME_ZONE = "America/Chicago";
export const CANCELLATION_BUSINESS_DEADLINE_HOUR = 17;

type CivilDate = { year: number; month: number; day: number };

function localParts(date: Date, timeZone = CANCELLATION_BUSINESS_TIME_ZONE): CivilDate {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value("year"), month: value("month"), day: value("day") };
}

function dateKey({ year, month, day }: CivilDate): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function shiftDate(date: CivilDate, days: number): CivilDate {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): CivilDate {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return { year, month, day: 1 + offset + (n - 1) * 7 };
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number): CivilDate {
  const last = new Date(Date.UTC(year, month, 0));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  return { year, month, day: last.getUTCDate() - offset };
}

function observedFixedHoliday(year: number, month: number, day: number): CivilDate {
  const actual = new Date(Date.UTC(year, month - 1, day));
  const weekday = actual.getUTCDay();
  return weekday === 6
    ? shiftDate({ year, month, day }, -1)
    : weekday === 0
      ? shiftDate({ year, month, day }, 1)
      : { year, month, day };
}

function federalHolidayKeys(year: number): Set<string> {
  const dates = [
    observedFixedHoliday(year, 1, 1),
    nthWeekdayOfMonth(year, 1, 1, 3),   // Martin Luther King Jr. Day
    nthWeekdayOfMonth(year, 2, 1, 3),   // Washington's Birthday
    lastWeekdayOfMonth(year, 5, 1),     // Memorial Day
    ...(year >= 2021 ? [observedFixedHoliday(year, 6, 19)] : []),
    observedFixedHoliday(year, 7, 4),
    nthWeekdayOfMonth(year, 9, 1, 1),   // Labor Day
    nthWeekdayOfMonth(year, 10, 1, 2),  // Columbus Day
    observedFixedHoliday(year, 11, 11), // Veterans Day
    nthWeekdayOfMonth(year, 11, 4, 4),  // Thanksgiving
    observedFixedHoliday(year, 12, 25),
  ];
  return new Set(dates.map(dateKey));
}

function isBusinessDay(date: CivilDate): boolean {
  const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  return ![-1, 0, 1].some((offset) => federalHolidayKeys(date.year + offset).has(dateKey(date)));
}

function zonedDateTimeToUtc(date: CivilDate, hour: number, timeZone: string): Date {
  const target = Date.UTC(date.year, date.month - 1, date.day, hour, 0, 0, 0);
  let candidate = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const rendered = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(candidate));
    const part = (type: string) => Number(rendered.find((item) => item.type === type)?.value);
    const renderedAsUtc = Date.UTC(
      part("year"), part("month") - 1, part("day"),
      part("hour"), part("minute"), part("second"),
    );
    const correction = target - renderedAsUtc;
    candidate += correction;
    if (correction === 0) break;
  }
  return new Date(candidate);
}

/** Add weekdays excluding observed U.S. federal holidays; deadline is 5 p.m. local. */
export function addCancellationBusinessDays(
  from: Date,
  businessDays: number,
  timeZone = CANCELLATION_BUSINESS_TIME_ZONE,
): Date {
  if (!Number.isInteger(businessDays) || businessDays < 0) {
    throw new RangeError("businessDays must be a non-negative integer");
  }
  let date = localParts(from, timeZone);
  let added = 0;
  while (added < businessDays) {
    date = shiftDate(date, 1);
    if (isBusinessDay(date)) added += 1;
  }
  return zonedDateTimeToUtc(date, CANCELLATION_BUSINESS_DEADLINE_HOUR, timeZone);
}
