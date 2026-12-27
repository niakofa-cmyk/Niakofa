import {
  normalizeHelperProfile,
  normalizeHelperQualifications,
  normalizeHelperSocialLinks,
} from "../lib/helper-profile";

describe("helper profile validation", () => {
  it("trims bio, dedupes languages case-insensitively, keeps vehicle", () => {
    expect(
      normalizeHelperProfile({
        helper_bio: "  Happy to help neighbors.  ",
        helper_languages: ["English", " spanish ", "SPANISH"],
        helper_vehicle: "truck",
      }),
    ).toEqual({
      helper_bio: "Happy to help neighbors.",
      helper_languages: ["English", "spanish"],
      helper_vehicle: "truck",
    });
  });

  it("allows clearing bio/vehicle and no languages", () => {
    expect(
      normalizeHelperProfile({ helper_bio: "   ", helper_languages: [], helper_vehicle: "" }),
    ).toEqual({ helper_bio: null, helper_languages: [], helper_vehicle: null });
  });

  it("rejects oversized bio, malformed languages, and unknown vehicles", () => {
    expect(
      normalizeHelperProfile({ helper_bio: "x".repeat(501), helper_languages: [] }),
    ).toBeNull();
    expect(normalizeHelperProfile({ helper_languages: ["<script>"] })).toBeNull();
    expect(normalizeHelperProfile({ helper_languages: "English" })).toBeNull();
    expect(
      normalizeHelperProfile({
        helper_languages: Array.from({ length: 17 }, (_, i) => `Language ${"abcdefghijklmnopq"[i]}`),
      }),
    ).toBeNull();
    expect(
      normalizeHelperProfile({ helper_languages: [], helper_vehicle: "helicopter" }),
    ).toBeNull();
    expect(normalizeHelperProfile(null)).toBeNull();
  });

  it("accepts known qualifications and social links, omits them when absent", () => {
    expect(
      normalizeHelperProfile({
        helper_languages: ["English"],
        helper_qualifications: ["Licensed plumber", "Licensed plumber"],
        helper_social_links: "@helper, facebook.com/helper",
      }),
    ).toEqual({
      helper_bio: null,
      helper_languages: ["English"],
      helper_vehicle: null,
      helper_qualifications: ["Licensed plumber"],
      helper_social_links: ["@helper, facebook.com/helper"],
    });
    // Absent fields stay absent so older clients cannot wipe them.
    expect(normalizeHelperProfile({ helper_languages: [] })).not.toHaveProperty(
      "helper_qualifications",
    );
    expect(
      normalizeHelperProfile({ helper_languages: [], helper_social_links: null }),
    ).toMatchObject({ helper_social_links: null });
  });

  it("rejects invented qualifications and malformed social links", () => {
    expect(normalizeHelperQualifications(["Licensed plumber"])).toEqual([
      "Licensed plumber",
    ]);
    expect(normalizeHelperQualifications(["Brain surgeon"])).toBeNull();
    // Background-check status is never self-claimable; legacy values strip.
    expect(
      normalizeHelperQualifications(["Background check completed", "Licensed plumber"]),
    ).toEqual(["Licensed plumber"]);
    expect(normalizeHelperQualifications("Licensed plumber")).toBeNull();
    // Signup's free-text string shape normalizes to a one-entry array.
    expect(normalizeHelperSocialLinks("  @helper  ")).toEqual(["@helper"]);
    expect(normalizeHelperSocialLinks("")).toBeNull();
    expect(normalizeHelperSocialLinks(["<script>"])).toBeUndefined();
    expect(normalizeHelperSocialLinks(42)).toBeUndefined();
    expect(
      normalizeHelperProfile({
        helper_languages: [],
        helper_qualifications: ["Brain surgeon"],
      }),
    ).toBeNull();
  });
});
