import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  sellerStandingAllowsDiscovery,
  type SellerStanding,
} from "../lib/exchange-discovery-standing";

/**
 * Seller-standing Exchange listing discovery guard. A listing stays
 * "active" + moderation "approved" when its seller is later denied,
 * suspended, banned, or queued for deletion; pickup creation already
 * re-checks both accounts (exchangeAccountsAreActive) and the Sparks
 * feed already filters seller approval/suspension, but the listing list
 * and detail reads had no seller-standing check, so a removed account's
 * listings — seller name/avatar, neighborhood, pickup notes, media —
 * stayed discoverable. The seller's own views stay exempt.
 */
const good: SellerStanding = {
  approval_status: "approved",
  is_suspended: false,
  trust_score: 10,
  deletion_status: "active",
};

describe("sellerStandingAllowsDiscovery", () => {
  it("allows an approved seller in good standing", () => {
    expect(sellerStandingAllowsDiscovery(good)).toBe(true);
    expect(sellerStandingAllowsDiscovery({ ...good, trust_score: null })).toBe(true);
    expect(sellerStandingAllowsDiscovery({ ...good, deletion_status: null })).toBe(true);
    expect(sellerStandingAllowsDiscovery({ ...good, trust_score: 0 })).toBe(true);
  });

  it("hides denied, pending, suspended, banned, and deletion-queued sellers", () => {
    expect(sellerStandingAllowsDiscovery({ ...good, approval_status: "denied" })).toBe(false);
    expect(sellerStandingAllowsDiscovery({ ...good, approval_status: "pending" })).toBe(false);
    expect(sellerStandingAllowsDiscovery({ ...good, is_suspended: true })).toBe(false);
    expect(sellerStandingAllowsDiscovery({ ...good, trust_score: -1 })).toBe(false);
    expect(sellerStandingAllowsDiscovery({ ...good, trust_score: -5 })).toBe(false);
    expect(sellerStandingAllowsDiscovery({ ...good, deletion_status: "pending_purge" })).toBe(false);
  });

  it("fails closed on a missing seller row", () => {
    expect(sellerStandingAllowsDiscovery(null)).toBe(false);
    expect(sellerStandingAllowsDiscovery(undefined)).toBe(false);
  });
});

describe("exchange listing discovery wiring", () => {
  it("defines one standing condition mirroring the approved-actor bar", async () => {
    const lib = await fs.readFile(new URL("../lib/exchange-discovery-standing.ts", import.meta.url), "utf8");
    expect(lib).toContain("discoverableSellerCondition");
    expect(lib).toContain("${usersTable.approval_status} = 'approved'");
    expect(lib).toContain("${usersTable.is_suspended} = false");
    expect(lib).toContain("${usersTable.trust_score} IS NULL OR ${usersTable.trust_score} > -1");
    expect(lib).toContain("${usersTable.deletion_status} IS NULL OR ${usersTable.deletion_status} = 'active'");
  });

  it("filters the listings list in discovery scope, mine exempt", async () => {
    const route = await fs.readFile(new URL("../routes/community-exchange.ts", import.meta.url), "utf8");
    const list = route.slice(
      route.indexOf('router.get("/community/exchange/listings", requireAuth'),
      route.indexOf('router.get("/community/exchange/listings/:id", requireAuth'),
    );
    expect(list).toContain("mine ? undefined : discoverableSellerCondition(exchangeListingsTable.seller_id)");
  });

  it("404s the listing detail for non-owners when the seller lost standing", async () => {
    const route = await fs.readFile(new URL("../routes/community-exchange.ts", import.meta.url), "utf8");
    const detail = route.slice(
      route.indexOf('router.get("/community/exchange/listings/:id", requireAuth'),
      route.indexOf('router.post("/community/exchange/listings", requireAuth'),
    );
    expect(detail).toContain("listingSellerInGoodStanding(listing.seller_id)");
    expect(detail).toContain('res.status(404).json({ error: "Listing not found" })');
    // The standing lookup itself must fail closed.
    const helper = route.slice(route.indexOf("async function listingSellerInGoodStanding"));
    expect(helper).toContain("sellerStandingAllowsDiscovery(seller)");
    expect(helper).toContain("return false");
  });
});
