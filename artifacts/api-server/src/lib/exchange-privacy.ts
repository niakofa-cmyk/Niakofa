const NO_PRIVATE_CONTACT = /(?:https?:\/\/|www\.|@|(?:\+?[\d][\d\s().-]{6,}\d)|\b(?:text|call|email|venmo|cash\s*app|zelle|whatsapp|telegram)\b)/i;
// Match house numbers with optional letter suffixes and streets with ordinal
// numbers as well as words (e.g. "12B Main Street", "123 5th Avenue").
const EXACT_STREET_ADDRESS = /\b\d{1,6}[A-Za-z]?\s+(?:(?:[A-Za-z][\w.'-]*|\d+(?:st|nd|rd|th)?)\s+){0,5}(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|way|court|ct|parkway|pkwy|highway|hwy|terrace|ter|place|pl|circle|cir|trail|trl|route|rt)\b/i;
const PRIVATE_RESIDENCE = /\b(?:my|your|their|our)\s+(?:house|home|apartment|residence|place)\b|\b(?:apartment|apt|unit|suite|ste|front|back)\s*(?:#?\s*[a-z0-9-]+)?\b|\b(?:front|back)\s+(?:door|porch|yard)\b|\bdriveway\b/i;
// Reject common GPS representations as well as addresses. Exchange keeps
// only privacy-rounded coordinates for matching; exact coordinates do not
// belong in any user-visible title, note, or pickup window.
const DECIMAL_COORDINATE_PAIR = /\b[+-]?\d{1,3}\.\d+\s*(?:[,/;]|\s+)\s*[+-]?\d{1,3}\.\d+\b/;
const HEMISPHERE_COORDINATE_PAIR = /\b(?:\d{1,3}(?:\.\d+)?\s*°?\s*[NS]\s*(?:[,/;]|\s+)\s*\d{1,3}(?:\.\d+)?\s*°?\s*[EW]|\d{1,3}(?:\.\d+)?\s*°?\s*[EW]\s*(?:[,/;]|\s+)\s*\d{1,3}(?:\.\d+)?\s*°?\s*[NS])\b/i;

/**
 * All displayed Exchange text must avoid contact details and precise private
 * locations, even if the field is labeled as a title, note or time window.
 */
function serializeExchangeValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serializeExchangeValue);
  if (value != null && typeof value === "object"
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return serializeExchangeRecord(value as Record<string, unknown>);
  }
  return value;
}

/**
 * Exchange responses never carry stored coordinates, at any depth: listing
 * rows, nested media, pickup rows and dispute evidence all pass through here
 * so an exact point cannot leak via a nested object. Dates become ISO strings.
 */
export function serializeExchangeRecord(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => key !== "latitude" && key !== "longitude")
      // geog is the same point in PostGIS form; lat/lng are its short names.
      .filter(([key]) => key !== "geog")
      .filter(([key]) => key !== "lat" && key !== "lng")
      .map(([key, value]) => [key, serializeExchangeValue(value)]),
  );
}

export function sanitizePublicPickupArea(value: string): boolean {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return true;
  return !NO_PRIVATE_CONTACT.test(normalized)
    && !EXACT_STREET_ADDRESS.test(normalized)
    && !PRIVATE_RESIDENCE.test(normalized)
    && !DECIMAL_COORDINATE_PAIR.test(normalized)
    && !HEMISPHERE_COORDINATE_PAIR.test(normalized);
}