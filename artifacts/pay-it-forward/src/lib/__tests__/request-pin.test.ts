import { describe, test } from "node:test";
import * as assert from "node:assert";
import { parseUrlPin } from "../request-pin";

const params = (qs: string) => new URLSearchParams(qs);

describe("request form URL pin", () => {
  test("no params means no pin (never 0,0)", () => {
    assert.equal(parseUrlPin(params("")), null);
    assert.equal(parseUrlPin(params("category=yard-work")), null);
    assert.equal(parseUrlPin(null), null);
    assert.equal(parseUrlPin(undefined), null);
  });

  test("a single param or an empty value means no pin", () => {
    assert.equal(parseUrlPin(params("lat=32.7555")), null);
    assert.equal(parseUrlPin(params("lng=-97.3308")), null);
    assert.equal(parseUrlPin(params("lat=&lng=-97.3308")), null);
    assert.equal(parseUrlPin(params("lat=32.7555&lng=")), null);
  });

  test("an explicit 0,0 and out-of-range or non-numeric values mean no pin", () => {
    assert.equal(parseUrlPin(params("lat=0&lng=0")), null);
    assert.equal(parseUrlPin(params("lat=91&lng=0.5")), null);
    assert.equal(parseUrlPin(params("lat=32&lng=-181")), null);
    assert.equal(parseUrlPin(params("lat=abc&lng=-97.3308")), null);
  });

  test("a real pair wins as the pin", () => {
    assert.deepEqual(parseUrlPin(params("lat=32.7555&lng=-97.3308")), { lat: 32.7555, lng: -97.3308 });
    assert.deepEqual(parseUrlPin(params("lat=0&lng=-97.3308")), { lat: 0, lng: -97.3308 });
  });
});
