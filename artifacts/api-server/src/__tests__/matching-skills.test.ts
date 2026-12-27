import { describe, expect, it } from "@jest/globals";
import { skillMatchesCategory } from "../lib/matching";

describe("helper skill -> request category matching", () => {
  it("matches identical snake_case values (onboarding stores yard_work etc.)", () => {
    expect(skillMatchesCategory("yard_work", "yard_work")).toBe(true);
    expect(skillMatchesCategory("pet_care", "pet_care")).toBe(true);
    expect(skillMatchesCategory("tech_support", "tech_support")).toBe(true);
    expect(skillMatchesCategory("event_setup", "event_setup")).toBe(true);
  });

  it("maps onboarding skill vocabulary to the category it serves", () => {
    expect(skillMatchesCategory("home_repair", "plumbing")).toBe(true);
    expect(skillMatchesCategory("home_repair", "electrical")).toBe(true);
    expect(skillMatchesCategory("moving_labor", "heavy_lifting")).toBe(true);
    expect(skillMatchesCategory("senior_care", "elder_care")).toBe(true);
    expect(skillMatchesCategory("meal_prep", "cooking")).toBe(true);
    expect(skillMatchesCategory("language_help", "translation")).toBe(true);
    expect(skillMatchesCategory("groceries", "grocery_shopping")).toBe(true);
  });

  it("maps profile Helper Settings specialty ids to categories", () => {
    expect(skillMatchesCategory("tech_support", "tech")).toBe(true);
    expect(skillMatchesCategory("technology_help", "tech")).toBe(true);
    expect(skillMatchesCategory("home_repair", "repairs")).toBe(true);
    expect(skillMatchesCategory("meal_prep", "meals")).toBe(true);
    expect(skillMatchesCategory("financial_coaching", "financial")).toBe(true);
    expect(skillMatchesCategory("transportation", "transportation")).toBe(true);
  });

  it("still matches loose free-text specialties", () => {
    expect(skillMatchesCategory("tech_support", "Tech support")).toBe(true);
    expect(skillMatchesCategory("childcare", "childcare")).toBe(true);
  });

  it("does not match unrelated skills", () => {
    expect(skillMatchesCategory("childcare", "plumbing")).toBe(false);
    expect(skillMatchesCategory("yard_work", "tutoring")).toBe(false);
    expect(skillMatchesCategory("medical", "")).toBe(false);
  });
});
