/**
 * Validation for a helper updating their own bio/languages/vehicle after
 * onboarding. Mirrors the signup vocabulary (login.tsx HELPER_LANGUAGES /
 * VEHICLE_OPTIONS) while preserving unknown stored languages so an older
 * profile is never silently wiped by opening Settings.
 */
export const MAX_HELPER_BIO_LENGTH = 500;
export const MAX_HELPER_LANGUAGES = 16;
export const HELPER_VEHICLES = [
  "car",
  "truck",
  "van",
  "motorcycle",
  "bicycle",
  "none",
] as const;

export interface HelperProfileUpdate {
  helper_bio: string | null;
  helper_languages: string[];
  helper_vehicle: string | null;
}

export function normalizeHelperProfile(input: unknown): HelperProfileUpdate | null {
  if (!input || typeof input !== "object") return null;
  const { helper_bio, helper_languages, helper_vehicle } = input as {
    helper_bio?: unknown;
    helper_languages?: unknown;
    helper_vehicle?: unknown;
  };

  let bio: string | null = null;
  if (helper_bio !== undefined && helper_bio !== null) {
    if (typeof helper_bio !== "string") return null;
    bio = helper_bio.trim() || null;
    if (bio && bio.length > MAX_HELPER_BIO_LENGTH) return null;
  }

  if (!Array.isArray(helper_languages)) return null;
  const seen = new Set<string>();
  const languages: string[] = [];
  for (const raw of helper_languages) {
    if (typeof raw !== "string") return null;
    const language = raw.trim().replace(/\s+/g, " ");
    if (!/^[\p{L}][\p{L} '-]{0,39}$/u.test(language)) return null;
    const key = language.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      languages.push(language);
    }
  }
  if (languages.length > MAX_HELPER_LANGUAGES) return null;

  let vehicle: string | null = null;
  if (helper_vehicle !== undefined && helper_vehicle !== null && helper_vehicle !== "") {
    if (
      typeof helper_vehicle !== "string" ||
      !(HELPER_VEHICLES as readonly string[]).includes(helper_vehicle)
    ) {
      return null;
    }
    vehicle = helper_vehicle;
  }

  return { helper_bio: bio, helper_languages: languages, helper_vehicle: vehicle };
}
