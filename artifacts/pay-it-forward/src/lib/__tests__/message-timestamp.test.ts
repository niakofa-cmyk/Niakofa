import assert from "node:assert/strict";
import test from "node:test";
import { formatMessageTime, formatMessageTimestamp } from "../messageTimestamp";

test("message timestamps render as a readable local date instead of ISO text", () => {
  const value = "2026-12-26T01:44:37.000Z";
  const label = formatMessageTimestamp(value, new Date("2026-12-27T12:00:00.000Z"));

  assert.notEqual(label, value);
  assert.doesNotMatch(label, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(
    label,
    new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(value)),
  );
});

test("same-day message timestamps show a localized time", () => {
  const value = "2026-12-27T11:15:00.000Z";
  const now = new Date("2026-12-27T12:00:00.000Z");
  assert.equal(formatMessageTimestamp(value, now), formatMessageTime(value));
  assert.notEqual(formatMessageTime(value), value);
});

test("missing or invalid message timestamps do not leak raw values", () => {
  assert.equal(formatMessageTimestamp(null), "");
  assert.equal(formatMessageTimestamp("not-a-date"), "");
});
