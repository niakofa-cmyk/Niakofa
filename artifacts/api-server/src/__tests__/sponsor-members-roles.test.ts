import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const fundingPath = new URL("../routes/civic-funding.ts", import.meta.url);
const civicPath = new URL("../routes/civic.ts", import.meta.url);
const govSponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);
const schemaPath = new URL(
  "../../../../lib/db/src/schema/government-sponsors.ts",
  import.meta.url,
);
const migrationPath = new URL(
  "../../../../lib/db/migrations/0219_sponsor_members.sql",
  import.meta.url,
);

// Sponsor generalization 11(c) slice 3: sponsor-side members/roles.
// A sponsor is an entity, not one person's account: the submitter is the
// owner, owners invite members by email (pending until accepted), and only
// ACTIVE members resolve sponsor powers. No money logic changes.
describe("sponsor members/roles (11c slice 3)", () => {
  it("migration creates the members table and backfills owners", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "government_sponsor_members"');
    expect(sql).toContain('"government_sponsor_id" integer NOT NULL');
    expect(sql).toContain("SELECT \"id\", \"submitted_by_user_id\", 'owner', 'active', now()");
    expect(sql).toContain("ON CONFLICT (\"government_sponsor_id\", \"user_id\") DO NOTHING");
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).not.toContain("authorized_amount");
  });

  it("schema defines the members table with a unique sponsor+user pair", async () => {
    const src = await fs.readFile(schemaPath, "utf8");
    expect(src).toContain("governmentSponsorMembersTable");
    expect(src).toContain('unique("gov_sponsor_members_unique")');
    expect(src).toContain('SPONSOR_MEMBER_ROLES = ["owner", "member"]');
  });

  it("civic-funding resolver falls back to active membership only", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).toContain('sponsor_role: "owner"');
    expect(src).toContain("governmentSponsorMembersTable");
    expect(src).toContain('eq(governmentSponsorMembersTable.status, "active")');
    expect(src).toContain('eq(governmentSponsorsTable.approval_status, "approved")');
  });

  it("civic portal/needs resolver honors active membership too", async () => {
    const src = await fs.readFile(civicPath, "utf8");
    expect(src).toContain("governmentSponsorMembersTable");
    expect(src).toContain('eq(governmentSponsorMembersTable.status, "active")');
  });

  it("member management is owner-gated and invite is pending-first", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).toContain('"/civic/funding/members"');
    expect(src).toContain('"/civic/funding/members/accept"');
    expect(src).toContain('"/civic/funding/members/:userId"');
    expect(src).toContain("Only the sponsor owner can invite members.");
    expect(src).toContain("Only the sponsor owner can remove members.");
    expect(src).toContain('status: "pending"');
    expect(src).toContain("isBlockedBetween(userId, invitee.id)");
    expect(src).toContain("Owner cannot remove themselves.");
  });

  it("approval creates the submitter's owner membership", async () => {
    const src = await fs.readFile(govSponsorsPath, "utf8");
    expect(src).toContain("governmentSponsorMembersTable");
    expect(src).toContain('role: "owner"');
    expect(src).toContain('approval_status === "approved"');
  });
});
