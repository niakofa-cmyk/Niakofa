import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import {
  EXCHANGE_SERVICE_CATEGORIES,
  HELP_CATEGORIES,
  requiresHelpFlow,
  SENSITIVE_CATEGORIES,
} from "@workspace/trust-tiers";

describe("unified category taxonomy", () => {
  it("matches the 29 categories of the help-request API contract", () => {
    const spec = readFileSync(new URL("../../../../lib/api-spec/openapi.yaml", import.meta.url), "utf8");
    const contract = spec.match(/enum: \[(groceries,[^\]]+)\]/)![1]!.split(",").map((v) => v.trim());
    expect(HELP_CATEGORIES).toHaveLength(29);
    expect([...HELP_CATEGORIES].sort()).toEqual(contract.sort());
  });

  it("never lets the Exchange bypass the helper gate or take emergencies", () => {
    for (const category of [...SENSITIVE_CATEGORIES, "emergency"]) {
      expect(requiresHelpFlow(category)).toBe(true);
      expect(EXCHANGE_SERVICE_CATEGORIES).not.toContain(category);
    }
    expect(EXCHANGE_SERVICE_CATEGORIES).toHaveLength(29 - SENSITIVE_CATEGORIES.length - 1);
  });
});
