/**
 * Validation for a helper updating their own skills after onboarding.
 * Skills are stored as short slug-like strings (e.g. "yard_work");
 * matching normalizes them, so keep the stored form tidy and bounded.
 */
export const MAX_HELPER_SKILLS = 30;

export function normalizeHelperSkills(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  const seen = new Set<string>();
  const skills: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") return null;
    const skill = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!/^[a-z0-9_]{1,40}$/.test(skill)) return null;
    if (!seen.has(skill)) {
      seen.add(skill);
      skills.push(skill);
    }
  }
  if (skills.length === 0 || skills.length > MAX_HELPER_SKILLS) return null;
  return skills;
}
