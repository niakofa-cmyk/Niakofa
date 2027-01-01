import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item 2.7 slice 1 (owner-directed 2027-01-01): the map must be
// reachable from inside the existing five tabs. The two Community
// "more" surfaces (shell menu + More directory) render ONE shared item
// list with the Map entry first, the Community shell header carries a
// persistent Map button, and Profile — previously a dead end with no
// link to the map — links to it from Explore Community. The five-tab
// dock itself does not change.
const shared = readFileSync(
  new URL("../../components/community/communityMoreItems.ts", import.meta.url),
  "utf8",
);
const shell = readFileSync(
  new URL("../../components/community/CommunitySocialShell.tsx", import.meta.url),
  "utf8",
);
const directory = readFileSync(
  new URL("../../components/community/CommunityMoreDirectory.tsx", import.meta.url),
  "utf8",
);
const profile = readFileSync(
  new URL("../../pages/profile.tsx", import.meta.url),
  "utf8",
);

describe("community map access (§11 item 2.7)", () => {
  it("leads the shared more-list with the Map entry to the root map", () => {
    const mapIdx = shared.indexOf('href: "/"');
    expect(mapIdx).toBeGreaterThan(-1);
    expect(shared).toContain('label: k("Map")');
    // Map is the first entry in the list.
    expect(mapIdx).toBeLessThan(shared.indexOf('href: "/community/people"'));
    expect(mapIdx).toBeLessThan(shared.indexOf('href: "/community/requests"'));
  });

  it("both Community more surfaces render the one shared list", () => {
    expect(shell).toContain("getCommunityMoreItems()");
    expect(directory).toContain("getCommunityMoreDirectoryItems()");
    // Neither surface keeps its own divergent item list.
    expect(shell).not.toContain('href: "/community/pool", label: k("Community Pool")');
    expect(directory).not.toContain('href: "/community/requests", label: k("Requests")');
  });

  it("the directory view keeps Map first and repeats no People/Exchange dock entries", async () => {
    const { getCommunityMoreItems, getCommunityMoreDirectoryItems } = await import(
      "../../components/community/communityMoreItems"
    );
    const all = getCommunityMoreItems().map((item) => item.href);
    const dir = getCommunityMoreDirectoryItems().map((item) => item.href);
    expect(all[0]).toBe("/");
    expect(dir[0]).toBe("/");
    expect(dir).not.toContain("/community/people");
    expect(dir).not.toContain("/community/exchange");
    expect(dir).toContain("/community/requests");
    expect(dir).toContain("/profile");
  });

  it("keeps the deferred surfaces flag-gated in the shared list", () => {
    expect(shared).toContain('isLaunchFeatureEnabled("diaspora")');
    expect(shared).toContain('isLaunchFeatureEnabled("familyLegacy")');
    expect(shared).toContain('isLaunchFeatureEnabled("kids")');
  });

  it("gives the Community shell header a persistent Map button", () => {
    expect(shell).toContain('data-testid="button-community-header-map"');
    expect(shell).toContain('onClick={() => onRoute("/")');
  });

  it("links Profile to the map from Explore Community", () => {
    expect(profile).toContain('data-testid="link-profile-map"');
    expect(profile).toContain('onClick={() => setLocation("/")}');
  });
});
