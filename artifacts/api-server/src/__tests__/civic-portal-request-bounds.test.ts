import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import { parseCivicPortalRequestBody } from "../lib/civic-portal-request";

// POST /civic/portal/requests inserts a help request directly, bypassing
// POST /requests. estimated_hours was unbounded there even though it scales
// the Community Pool guaranteed minimum at completion (hours x rate), so an
// approved sponsor account could queue an unbounded pool payout obligation.
describe("civic portal request bounds", () => {
  it("accepts the frontend payload shape and normalizes it", () => {
    const parsed = parseCivicPortalRequestBody({
      title: "  Grocery delivery for elderly residents  ",
      description: null,
      category: "Food & Groceries",
      urgency: "high",
      neighborhood: null,
      estimated_hours: 2.25,
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        title: "Grocery delivery for elderly residents",
        description: null,
        category: "food_&_groceries",
        urgency: "high",
        neighborhood: null,
        lat: 32.7555,
        lng: -97.3308,
        estimated_hours: 2.3,
      },
    });
  });

  it("rejects estimated_hours outside the 0.5-24 pool-obligation cap", () => {
    for (const estimated_hours of [0.25, 24.1, 40, 100_000, "2", Number.NaN]) {
      const parsed = parseCivicPortalRequestBody({ title: "Park cleanup", estimated_hours });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).toContain("estimated_hours");
    }
    expect(parseCivicPortalRequestBody({ title: "Park cleanup", estimated_hours: 24 }).ok).toBe(true);
    expect(parseCivicPortalRequestBody({ title: "Park cleanup" }).ok).toBe(true);
  });

  it("rejects unbounded or mistyped text, urgency, and coordinates", () => {
    const badBodies: unknown[] = [
      { title: "x".repeat(81) },
      { title: 42 },
      { title: "Park cleanup", description: "x".repeat(5_001) },
      { title: "Park cleanup", description: 42 },
      { title: "Park cleanup", neighborhood: "x".repeat(121) },
      { title: "Park cleanup", category: "x".repeat(81) },
      { title: "Park cleanup", urgency: "whenever" },
      { title: "Park cleanup", urgency: 3 },
      { title: "Park cleanup", lat: 999, lng: -97.3 },
      { title: "Park cleanup", lat: "32.7", lng: -97.3 },
      null,
      [],
    ];
    for (const body of badBodies) {
      expect(parseCivicPortalRequestBody(body).ok).toBe(false);
    }
  });

  it("route parses through the bounded validator before inserting", async () => {
    const src = await fs.readFile(new URL("../routes/civic.ts", import.meta.url), "utf8");
    expect(src).toContain("parseCivicPortalRequestBody(req.body)");
    expect(src).not.toContain("estimated_hours: typeof estimated_hours");
  });
});
