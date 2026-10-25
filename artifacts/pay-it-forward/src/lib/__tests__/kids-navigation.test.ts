import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (relativePath: string) =>
  fs.readFileSync(path.join(__dirname, relativePath), "utf8");

describe("Niakofa Kids discovery links", () => {
  test("Kids is present in the shared desktop and mobile navigation", () => {
    const sharedNav = source("../appNavItems.ts");

    assert.match(sharedNav, /key: "kids", label: "Niakofa Kids", icon: Baby, href: "\/kids\/", testId: "link-niakofa-kids"/);
    assert.match(sharedNav, /isActive: \(l\) => l\.startsWith\("\/kids"\)/);
  });

  test("Kids is reachable from the mobile map menu and both Community directories", () => {
    const mapNav = source("../../components/BottomNav.tsx");
    const communityMenu = source("../../components/community/CommunitySocialShell.tsx");
    const communityDirectory = source("../../components/community/CommunityMoreDirectory.tsx");

    assert.match(mapNav, /href="\/kids\/"/);
    assert.match(mapNav, /aria-label="Open Niakofa Kids"/);
    assert.match(mapNav, /data-testid="link-niakofa-kids-map-menu"/);
    assert.match(communityMenu, /href: "\/kids\/", label: "Niakofa Kids", description: "Stories, imagination, and family-friendly projects", icon: Baby/);
    assert.match(communityDirectory, /href: "\/kids\/", label: "Niakofa Kids", description: "Stories, imagination, and family-friendly projects", icon: Baby/);
  });

  test("visitors can find Kids from login and the Kids routes render before authentication", () => {
    const login = source("../../pages/login.tsx");
    const app = source("../../App.tsx");

    assert.match(login, /href="\/kids\/"[\s\S]*data-testid="link-niakofa-kids-login"[\s\S]*Explore Niakofa Kids/);
    assert.match(app, /if \(isKidsHome\) return <KidsHomePage \/>;/);
    assert.match(app, /if \(isWarForMars\) return <WarForMarsLandingPage \/>;/);
  });
});
