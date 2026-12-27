import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";
import { basicsEs } from "../../locales/basics";

const src = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const FILES = [
  "pages/settings.tsx", "pages/dashboard.tsx", "lib/appNavItems.ts",
  "components/DesktopSidebar.tsx", "components/MobileNavDrawer.tsx", "components/BottomNav.tsx",
];
/** Excluded areas that stay in English. */
const ENGLISH_ONLY = new Set(["Niakofa Kids", "AI Assistant (Nia)", "Niakofa"]);

function markedStrings(source: string): string[] {
  return [...source.matchAll(/\b(?:tx|k)\(\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!) as string);
}

describe("Spanish basics", () => {
  for (const file of FILES) {
    it(`has Spanish for every marked string in ${file}`, () => {
      const marked = markedStrings(src(file));
      expect(marked.length).toBeGreaterThan(0);
      expect(marked.filter((s) => !(s in basicsEs) && !ENGLISH_ONLY.has(s))).toEqual([]);
    });
  }

  it("keeps the same placeholders in every translation", () => {
    const slots = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort();
    for (const [english, spanish] of Object.entries(basicsEs)) expect(slots(spanish)).toEqual(slots(english));
  });

  it("leaves payment type names in English", () => {
    for (const [english, spanish] of Object.entries(basicsEs)) {
      for (const name of ["Pay Now", "Pay It Forward", "Goodwill"]) {
        if (english.includes(name)) expect(spanish).toContain(name);
      }
    }
  });

  it("clears the language on logout and sets the document language", () => {
    expect(src("i18n.ts")).toContain('removeItem("niakofa_lang")');
    for (const file of ["lib/AppContext.tsx", "pages/profile.tsx", "pages/pending-approval.tsx"]) {
      expect(src(file)).toContain("clearSessionLanguage();");
    }
    expect(src("i18n.ts")).toContain("document.documentElement.lang");
  });
});
