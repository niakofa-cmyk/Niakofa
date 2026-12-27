import { normalizeHelperProfile } from "../lib/helper-profile";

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
});
