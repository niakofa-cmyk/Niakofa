import { describe, test } from "node:test";
import * as assert from "node:assert";
import {
  normalizeCityName,
  personMatchesPeopleCity,
  resolvePeopleCity,
} from "../people-city";

describe("people city", () => {
  test("account city wins, Fort Worth pilot is the fallback", () => {
    assert.equal(resolvePeopleCity("Dallas"), "Dallas");
    assert.equal(resolvePeopleCity("  Fort Worth, TX "), "Fort Worth, TX");
    assert.equal(resolvePeopleCity(""), "Fort Worth");
    assert.equal(resolvePeopleCity("   "), "Fort Worth");
    assert.equal(resolvePeopleCity(null), "Fort Worth");
    assert.equal(resolvePeopleCity(undefined), "Fort Worth");
  });

  test("city names normalize across state suffix and case", () => {
    assert.equal(normalizeCityName("Fort Worth, TX"), "fort worth");
    assert.equal(normalizeCityName("  FORT   WORTH "), "fort worth");
    assert.equal(normalizeCityName(null), "");
  });

  test("known other city excluded, unlisted city kept", () => {
    assert.equal(personMatchesPeopleCity("Fort Worth, TX", "Fort Worth"), true);
    assert.equal(personMatchesPeopleCity("New York", "Fort Worth"), false);
    assert.equal(personMatchesPeopleCity("", "Fort Worth"), true);
    assert.equal(personMatchesPeopleCity(null, "Fort Worth"), true);
  });
});
