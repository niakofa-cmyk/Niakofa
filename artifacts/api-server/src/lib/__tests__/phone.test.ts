import { normalizePhoneE164 } from "../phone";

describe("normalizePhoneE164", () => {
  it("normalizes common US formats to +1 E.164", () => {
    expect(normalizePhoneE164("8175550100")).toBe("+18175550100");
    expect(normalizePhoneE164("817 555 0100")).toBe("+18175550100");
    expect(normalizePhoneE164("(817) 555-0100")).toBe("+18175550100");
    expect(normalizePhoneE164("1-817-555-0100")).toBe("+18175550100");
    expect(normalizePhoneE164("+1 817 555 0100")).toBe("+18175550100");
  });

  it("keeps valid international numbers", () => {
    expect(normalizePhoneE164("+234 901 234 5678")).toBe("+2349012345678");
    expect(normalizePhoneE164("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("rejects numbers Twilio could never text", () => {
    expect(normalizePhoneE164("mom")).toBeNull();
    expect(normalizePhoneE164("817-CALL-NOW")).toBeNull();
    expect(normalizePhoneE164("555-0100")).toBeNull();
    expect(normalizePhoneE164("")).toBeNull();
    expect(normalizePhoneE164("+012345678")).toBeNull();
    expect(normalizePhoneE164("+123")).toBeNull();
    expect(normalizePhoneE164(8175550100)).toBeNull();
    expect(normalizePhoneE164(null)).toBeNull();
  });
});
