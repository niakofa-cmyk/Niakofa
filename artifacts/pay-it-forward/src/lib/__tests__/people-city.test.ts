import { describe, test } from "node:test";
import * as assert from "node:assert";
import {
  normalizeCityName,
  personMatchesPeopleCity,
  resolvePeopleCity,
} from "../people-city";

describe("people city", () => {
  test("account city wins; no hardcoded fallback city when unset", () => {
    assert.equal(resolvePeopleCity("Dallas"), "Dallas");
    assert.equal(resolvePeopleCity("  Fort Worth, TX "), "Fort Worth, TX");
    // L1: a city-less viewer is unscoped, never steered to the pilot city.
    assert.equal(resolvePeopleCity(""), "");
    assert.equal(resolvePeopleCity("   "), "");
    assert.equal(resolvePeopleCity(null), "");
    assert.equal(resolvePeopleCity(undefined), "");
  });

  test("city names normalize across state suffix and case", () => {
    assert.equal(normalizeCityName("Fort Worth, TX"), "fort worth");
    assert.equal(normalizeCityName("  FORT   WORTH "), "fort worth");
    assert.equal(normalizeCityName(null), "");
  });

  test("known other city excluded, unlisted city kept, unscoped matches all", () => {
    assert.equal(personMatchesPeopleCity("Fort Worth, TX", "Fort Worth"), true);
    assert.equal(personMatchesPeopleCity("New York", "Fort Worth"), false);
    assert.equal(personMatchesPeopleCity("", "Fort Worth"), true);
    assert.equal(personMatchesPeopleCity(null, "Fort Worth"), true);
    assert.equal(personMatchesPeopleCity("New York", ""), true);
    assert.equal(personMatchesPeopleCity("Dallas", ""), true);
  });
});
