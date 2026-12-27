import { normalizeHelperSkills } from "../lib/helper-skills";

describe("helper skills validation", () => {
  it("normalizes case/spacing and dedupes", () => {
    expect(normalizeHelperSkills([" Yard Work ", "yard_work", "PLUMBING"])).toEqual([
      "yard_work",
      "plumbing",
    ]);
  });

  it("rejects empty, oversized, and malformed lists", () => {
    expect(normalizeHelperSkills([])).toBeNull();
    expect(normalizeHelperSkills("plumbing")).toBeNull();
    expect(normalizeHelperSkills([42])).toBeNull();
    expect(normalizeHelperSkills(["<script>"])).toBeNull();
    expect(normalizeHelperSkills(Array.from({ length: 31 }, (_, i) => `skill_${i}`))).toBeNull();
  });
});
