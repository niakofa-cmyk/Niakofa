import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  civicPosterStandingAllowsDiscovery,
  type CivicPosterStanding,
} from "../lib/civic-need-discovery-standing";

/**
 * Poster-standing civic-need discovery + claim guard. A civic need stays
 * "open" when the sponsor account that posted it is later denied,
 * suspended, banned, or queued for deletion; the claim route already
 * barred blocked pairs and the lists already excluded them, but neither
 * re-checked poster standing, so a removed sponsor's needs stayed
 * discoverable and claimable — matching a helper into paid work whose
 * completion invoices an account no longer in good standing. Help
 * requests and Exchange listings already apply this bar. Participants
 * (poster, sponsor account, claimer) keep access.
 */
const good: CivicPosterStanding = {
  approval_status: "approved",
  is_suspended: false,
  trust_score: 10,
  deletion_status: "active",
};

describe("civicPosterStandingAllowsDiscovery", () => {
  it("allows an approved poster in good standing", () => {
    expect(civicPosterStandingAllowsDiscovery(good)).toBe(true);
    expect(civicPosterStandingAllowsDiscovery({ ...good, trust_score: null })).toBe(true);
    expect(civicPosterStandingAllowsDiscovery({ ...good, deletion_status: null })).toBe(true);
    expect(civicPosterStandingAllowsDiscovery({ ...good, trust_score: 0 })).toBe(true);
  });

  it("hides denied, pending, suspended, banned, and deletion-queued posters", () => {
    expect(civicPosterStandingAllowsDiscovery({ ...good, approval_status: "denied" })).toBe(false);
    expect(civicPosterStandingAllowsDiscovery({ ...good, approval_status: "pending" })).toBe(false);
    expect(civicPosterStandingAllowsDiscovery({ ...good, is_suspended: true })).toBe(false);
    expect(civicPosterStandingAllowsDiscovery({ ...good, trust_score: -1 })).toBe(false);
    expect(civicPosterStandingAllowsDiscovery({ ...good, trust_score: -5 })).toBe(false);
    expect(civicPosterStandingAllowsDiscovery({ ...good, deletion_status: "pending_purge" })).toBe(false);
  });

  it("fails closed on a missing poster row", () => {
    expect(civicPosterStandingAllowsDiscovery(null)).toBe(false);
    expect(civicPosterStandingAllowsDiscovery(undefined)).toBe(false);
  });
});

describe("civic need poster-standing wiring", () => {
  it("defines one standing condition mirroring the approved-actor bar", async () => {
    const lib = await fs.readFile(new URL("../lib/civic-need-discovery-standing.ts", import.meta.url), "utf8");
    expect(lib).toContain("discoverableCivicPosterCondition");
    expect(lib).toContain("${usersTable.approval_status} = 'approved'");
    expect(lib).toContain("${usersTable.is_suspended} = false");
    expect(lib).toContain("${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1");
    expect(lib).toContain("${usersTable.deletion_status} IS NULL OR ${usersTable.deletion_status} = 'active'");
  });

  it("filters browse (claimer exempt) and nearby lists by poster standing", async () => {
    const civic = await fs.readFile(new URL("../routes/civic.ts", import.meta.url), "utf8");
    const list = civic.slice(
      civic.indexOf('router.get("/civic/needs"'),
      civic.indexOf('router.get("/civic/needs/nearby"'),
    );
    expect(list).toContain("discoverableCivicPosterCondition(civicNeedsTable.posted_by_user_id)");
    expect(list).toContain("${civicNeedsTable.claimed_by_user_id} = ${req.authenticatedUserId!}");
    const nearby = civic.slice(
      civic.indexOf('router.get("/civic/needs/nearby"'),
      civic.indexOf('router.patch("/civic/needs/:id/claim"'),
    );
    expect(nearby).toContain("discoverableCivicPosterCondition(civicNeedsTable.posted_by_user_id)");
  });

  it("404s the detail read for non-participants when the poster lost standing", async () => {
    const civic = await fs.readFile(new URL("../routes/civic.ts", import.meta.url), "utf8");
    const detail = civic.slice(
      civic.indexOf('router.get("/civic/needs/:id"'),
      civic.indexOf('router.get("/civic/needs/:id/invoices"'),
    );
    expect(detail).toContain("civicPosterStandingAllowsDiscovery(poster)");
    expect(detail.indexOf("civicPosterStandingAllowsDiscovery")).toBeLessThan(detail.indexOf("serializeCivicNeedLocation"));
  });

  it("bars claiming a need whose poster or sponsor account lost standing, before the claim update", async () => {
    const civic = await fs.readFile(new URL("../routes/civic.ts", import.meta.url), "utf8");
    const claim = civic.slice(
      civic.indexOf('router.patch("/civic/needs/:id/claim"'),
      civic.indexOf("notifySponsorOfClaim(claimed.id"),
    );
    expect(claim).toContain("civicPosterStandingAllowsDiscovery(standingById.get(sid))");
    expect(claim.indexOf("civicPosterStandingAllowsDiscovery")).toBeLessThan(claim.indexOf("db.update(civicNeedsTable)"));
  });
});
