import { test } from "node:test";
import * as assert from "node:assert/strict";
import { resolveRequestCategory, resolveRequestUrgency } from "../request-category-handoff";

test("explicit help-flow category wins over a previously saved draft category", () => {
  assert.equal(resolveRequestCategory("medical", "groceries"), "medical");
  assert.equal(resolveRequestCategory("emergency", "other"), "emergency");
});

test("unprefilled requests retain their saved category and the existing fallback", () => {
  assert.equal(resolveRequestCategory(null, "transportation"), "transportation");
  assert.equal(resolveRequestCategory(null, null), "other");
});

test("emergency category forces emergency urgency; invalid urgency defaults medium", () => {
  assert.equal(resolveRequestUrgency(null, "emergency"), "emergency");
  assert.equal(resolveRequestUrgency("high", "medical"), "high");
  assert.equal(resolveRequestUrgency("bogus", "medical"), "medium");
});
