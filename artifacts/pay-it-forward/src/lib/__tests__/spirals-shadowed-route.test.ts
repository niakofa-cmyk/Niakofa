import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.9)(ii): the standalone /community/spirals route in App.tsx
// was shadowed — wouter's Switch is first-match and /community/:section
// is declared before it, so the route could never render. The canonical
// path is CommunityScreen rendering CommunitySpiralsTab inline for
// section === "spirals" (pages/community.tsx). The dead route
// declaration and its otherwise-unused lazy import are removed so a
// future edit cannot land on a route that never runs. This also closes
// the (2.8)(vii) shadowed-route item.
const app = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");
const communityPage = readFileSync(
  new URL("../../pages/community.tsx", import.meta.url),
  "utf8",
);

describe("spirals shadowed route (§11 item 2.9ii)", () => {
  it("App.tsx declares no standalone /community/spirals route", () => {
    expect(app).not.toContain('path="/community/spirals"');
    expect(app).not.toContain("component={CommunitySpiralsTab}");
  });

  it("App.tsx carries no CommunitySpiralsTab lazy import", () => {
    expect(app).not.toContain("CommunitySpiralsTab");
  });

  it("the canonical /community/:section route stays", () => {
    expect(app).toContain(
      '<Route path="/community/:section" component={CommunityScreen} />',
    );
  });

  it("CommunityScreen still renders the Spirals tab inline for the spirals section", () => {
    expect(communityPage).toContain(
      'import { CommunitySpiralsTab } from "@/components/CommunitySpiralsTab";',
    );
    expect(communityPage).toContain(
      '{normalizedSection === "spirals" && <CommunitySpiralsTab />}',
    );
  });
});
