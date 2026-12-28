import { validateRequestCreateFields } from "./request-create-validation";

// POST /civic/portal/requests inserts a standard help request directly,
// bypassing POST /requests. It must apply the same server-side bounds:
// estimated_hours scales the Community Pool guaranteed minimum at completion
// (hours x hourly rate), so an unbounded value from an approved sponsor
// account created an unbounded pool payout obligation — the exact abuse
// POST /requests caps estimated_hours at 0.5-24 to prevent. Title,
// description, neighborhood, and coordinates reuse the shared request
// bounds; urgency is limited to the values the claim/matching pipeline
// understands instead of storing arbitrary strings.

export const CIVIC_PORTAL_URGENCIES = ["low", "medium", "high", "emergency"] as const;
export type CivicPortalUrgency = (typeof CIVIC_PORTAL_URGENCIES)[number];

// Fort Worth, TX — platform home base, used when the client supplies no pin.
const FALLBACK_LAT = 32.7555;
const FALLBACK_LNG = -97.3308;

export interface CivicPortalRequestInput {
  title: string;
  description: string | null;
  category: string;
  urgency: CivicPortalUrgency;
  neighborhood: string | null;
  lat: number;
  lng: number;
  estimated_hours: number | null;
}

export type CivicPortalRequestParse =
  | { ok: true; value: CivicPortalRequestInput }
  | { ok: false; error: string };

function optionalString(
  body: Record<string, unknown>,
  field: string,
): { ok: true; value: string | null } | { ok: false; error: string } {
  const raw = body[field];
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, error: `${field} must be text.` };
  const trimmed = raw.trim();
  return { ok: true, value: trimmed || null };
}

export function parseCivicPortalRequestBody(body: unknown): CivicPortalRequestParse {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "title is required." };
  }
  const record = body as Record<string, unknown>;

  if (typeof record.title !== "string" || !record.title.trim()) {
    return { ok: false, error: "title is required." };
  }
  const description = optionalString(record, "description");
  if (!description.ok) return description;
  const neighborhood = optionalString(record, "neighborhood");
  if (!neighborhood.ok) return neighborhood;
  const categoryRaw = optionalString(record, "category");
  if (!categoryRaw.ok) return categoryRaw;
  if (categoryRaw.value && categoryRaw.value.length > 80) {
    return { ok: false, error: "category is too long — please use 80 characters or fewer." };
  }

  let urgency: CivicPortalUrgency = "medium";
  if (record.urgency !== undefined && record.urgency !== null) {
    if (
      typeof record.urgency !== "string" ||
      !(CIVIC_PORTAL_URGENCIES as readonly string[]).includes(record.urgency)
    ) {
      return { ok: false, error: `urgency must be one of: ${CIVIC_PORTAL_URGENCIES.join(", ")}.` };
    }
    urgency = record.urgency as CivicPortalUrgency;
  }

  let lat = FALLBACK_LAT;
  let lng = FALLBACK_LNG;
  if (record.lat !== undefined && record.lat !== null) {
    if (typeof record.lat !== "number") {
      return { ok: false, error: "Please confirm your pickup location on the map." };
    }
    lat = record.lat;
  }
  if (record.lng !== undefined && record.lng !== null) {
    if (typeof record.lng !== "number") {
      return { ok: false, error: "Please confirm your pickup location on the map." };
    }
    lng = record.lng;
  }

  const fieldError = validateRequestCreateFields({
    title: record.title,
    description: description.value,
    neighborhood: neighborhood.value,
    lat,
    lng,
  });
  if (fieldError) return { ok: false, error: fieldError };

  let estimatedHours: number | null = null;
  if (record.estimated_hours !== undefined && record.estimated_hours !== null) {
    const raw = record.estimated_hours;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0.5 || raw > 24) {
      return { ok: false, error: "estimated_hours must be between 0.5 and 24." };
    }
    estimatedHours = Math.round(raw * 10) / 10;
  }

  return {
    ok: true,
    value: {
      title: record.title.trim(),
      description: description.value,
      category: (categoryRaw.value || "other").toLowerCase().replace(/\s+/g, "_"),
      urgency,
      neighborhood: neighborhood.value,
      lat,
      lng,
      estimated_hours: estimatedHours,
    },
  };
}
