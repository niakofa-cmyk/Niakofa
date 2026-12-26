import assert from "node:assert/strict";
import test from "node:test";
import { formatOpenHours } from "../open-hours";

test("groups consecutive days and formats 12-hour times", () => {
  assert.equal(
    formatOpenHours(
      JSON.stringify({
        mon: "09:00-17:00",
        tue: "09:00-17:00",
        wed: "09:00-17:00",
        thu: "09:00-17:00",
        fri: "09:00-17:00",
        sat: "10:30-14:00",
        sun: null,
      }),
    ),
    "Mon–Fri 9 AM–5 PM · Sat 10:30 AM–2 PM",
  );
});

test("returns null for missing, malformed, or all-closed schedules", () => {
  assert.equal(formatOpenHours(null), null);
  assert.equal(formatOpenHours(undefined), null);
  assert.equal(formatOpenHours("not json"), null);
  assert.equal(formatOpenHours(JSON.stringify({ mon: null, sun: null })), null);
  assert.equal(formatOpenHours(JSON.stringify({ mon: "whenever" })), null);
});
