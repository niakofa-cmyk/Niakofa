import { CURRENT_TOS_VERSION, validateTosAcceptance } from "../lib/tos-waiver";

describe("validateTosAcceptance", () => {
  it("accepts exactly the current version", () => {
    expect(validateTosAcceptance({ version: CURRENT_TOS_VERSION })).toEqual({
      ok: true,
      version: CURRENT_TOS_VERSION,
    });
  });

  it("rejects an older version so it cannot overwrite a current acceptance", () => {
    const result = validateTosAcceptance({ version: "2025-01" });
    expect(result.ok).toBe(false);
  });

  it("rejects a version that never existed", () => {
    expect(validateTosAcceptance({ version: "2099-01" }).ok).toBe(false);
    expect(validateTosAcceptance({ version: "x".repeat(10000) }).ok).toBe(false);
  });

  it("rejects missing and non-string versions", () => {
    expect(validateTosAcceptance({}).ok).toBe(false);
    expect(validateTosAcceptance({ version: "" }).ok).toBe(false);
    expect(validateTosAcceptance({ version: 202607 }).ok).toBe(false);
    expect(validateTosAcceptance({ version: { v: CURRENT_TOS_VERSION } }).ok).toBe(false);
    expect(validateTosAcceptance(null).ok).toBe(false);
    expect(validateTosAcceptance(undefined).ok).toBe(false);
    expect(validateTosAcceptance("2026-07").ok).toBe(false);
  });
});
