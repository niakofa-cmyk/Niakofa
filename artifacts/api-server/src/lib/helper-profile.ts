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

// Same qualification vocabulary as helper signup (login.tsx
// HELPER_QUALIFICATIONS). These are trust claims ("Licensed plumber"),
// so only known values are accepted — arbitrary strings would let anyone
// invent a credential. "Background check completed" is deliberately NOT
// self-claimable: that status comes only from background_check_status.
export const HELPER_QUALIFICATIONS = [
  "CPR/First Aid certified",
  "Licensed contractor",
  "Licensed electrician",
  "Licensed plumber",
  "Certified EMT/Paramedic",
  "Certified teacher/tutor",
  "Food handler certified",
  "Commercial driver (CDL)",
  "Professional caregiver",
  "Fluent bilingual",
  "Military/Veteran",
  "Community volunteer experience",
  "Social work background",
] as const;

export const MAX_HELPER_SOCIAL_LINK_LENGTH = 200;
export const MAX_HELPER_SOCIAL_LINKS = 5;

/** Known qualifications only, deduped; null when malformed. */
export function normalizeHelperQualifications(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") return null;
    const value = raw.trim();
    // Legacy self-claimed value: strip instead of rejecting so existing
    // profiles can still save; the real status is background_check_status.
    if (value === "Background check completed") continue;
    if (!(HELPER_QUALIFICATIONS as readonly string[]).includes(value)) return null;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * Social links are a text[] column, but helper signup sends one free-text
 * string ("@instagram, Facebook profile…"). Accept both shapes and always
 * return an array (or null when empty) so the string form can never reach
 * Postgres as a malformed array literal and fail the whole application.
 */
export function normalizeHelperSocialLinks(
  input: unknown,
): string[] | null | undefined {
  if (input === undefined) return undefined;
  const entries = typeof input === "string" ? [input] : input;
  if (!Array.isArray(entries)) return undefined;
  const out: string[] = [];
  for (const raw of entries) {
    if (typeof raw !== "string") return undefined;
    const value = raw.trim().replace(/\s+/g, " ");
    if (!value) continue;
    if (value.length > MAX_HELPER_SOCIAL_LINK_LENGTH) return undefined;
    if (/[<>"'`\\]/.test(value)) return undefined;
    if (!out.includes(value)) out.push(value);
  }
  if (out.length > MAX_HELPER_SOCIAL_LINKS) return undefined;
  return out.length ? out : null;
}

export interface HelperProfileUpdate {
  helper_bio: string | null;
  helper_languages: string[];
  helper_vehicle: string | null;
  // Optional so an older client that doesn't send them can't wipe them.
  helper_qualifications?: string[];
  helper_social_links?: string[] | null;
}

export function normalizeHelperProfile(input: unknown): HelperProfileUpdate | null {
  if (!input || typeof input !== "object") return null;
  const {
    helper_bio,
    helper_languages,
    helper_vehicle,
    helper_qualifications,
    helper_social_links,
  } = input as {
    helper_bio?: unknown;
    helper_languages?: unknown;
    helper_vehicle?: unknown;
    helper_qualifications?: unknown;
    helper_social_links?: unknown;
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

  const update: HelperProfileUpdate = {
    helper_bio: bio,
    helper_languages: languages,
    helper_vehicle: vehicle,
  };

  if (helper_qualifications !== undefined) {
    const qualifications = normalizeHelperQualifications(helper_qualifications);
    if (!qualifications) return null;
    update.helper_qualifications = qualifications;
  }

  if (helper_social_links !== undefined) {
    // Present but undefined-normalizing means invalid; null/empty clears.
    if (helper_social_links === null) {
      update.helper_social_links = null;
    } else {
      const socialLinks = normalizeHelperSocialLinks(helper_social_links);
      if (socialLinks === undefined) return null;
      update.helper_social_links = socialLinks;
    }
  }

  return update;
}
