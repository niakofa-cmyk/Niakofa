import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const businessesPath = new URL("../routes/businesses.ts", import.meta.url);
const govSponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);

// POST /businesses and POST /gov-sponsors write into admin review queues and
// intentionally stay open to pending accounts. Their fields were cast from
// req.body unchecked: non-string values crashed on .trim() and strings had
// no length bound, so an unapproved account could spam the queues with
// arbitrarily large rows.
describe("application endpoint field bounds", () => {
  it("validates business applications with a bounded schema", async () => {
    const src = await fs.readFile(businessesPath, "utf8");
    expect(src).toContain("BusinessApplicationBody.safeParse(req.body)");
    expect(src).toMatch(/legal_name: z\.string\(\)\.trim\(\)\.min\(1\)\.max\(200\)/);
    expect(src).toMatch(/address: z\.string\(\)\.trim\(\)\.max\(500\)\.optional\(\)/);
    expect(src).toMatch(/phone: z\.string\(\)\.trim\(\)\.max\(50\)\.optional\(\)/);
  });

  it("validates business updates and member invites with bounded schemas", async () => {
    const src = await fs.readFile(businessesPath, "utf8");
    // PATCH /businesses/:id (owner-only) cast the same four fields unchecked.
    expect(src).toContain("BusinessUpdateBody.safeParse(req.body)");
    expect(src).toContain("const BusinessUpdateBody = BusinessApplicationBody.partial();");
    expect(src).not.toContain("req.body as Record<string, string | undefined>");
    // Invite email crashed on non-strings and had no length/format bound.
    expect(src).toContain("BusinessInviteBody.safeParse(req.body)");
    expect(src).toMatch(/email: z\.string\(\)\.trim\(\)\.email\(\)\.max\(254\)/);
    expect(src).toMatch(/role: z\.enum\(\["owner", "staff"\]\)\.optional\(\)/);
  });

  it("validates gov-sponsor applications with a bounded schema", async () => {
    const src = await fs.readFile(govSponsorsPath, "utf8");
    expect(src).toContain("GovSponsorApplicationBody.safeParse(req.body)");
    expect(src).toMatch(/entity_name: z\.string\(\)\.trim\(\)\.min\(1\)\.max\(200\)/);
    expect(src).toMatch(/contact_email: z\.string\(\)\.trim\(\)\.email\(\)\.max\(254\)/);
    expect(src).toMatch(/description: z\.string\(\)\.trim\(\)\.max\(2000\)\.optional\(\)/);
  });
});
