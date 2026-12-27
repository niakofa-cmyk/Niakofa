import { readFileSync } from "node:fs";
import { exactLocationAudience, sanitizeHelperBroadcastPayload } from "../lib/helper-tracking";

const HELPER = 10;
const row = (requester_id: number, status: string, helper_id: number | null = HELPER) =>
  ({ requester_id, helper_id, status });

describe("exact helper location audience", () => {
  it("includes only matched requesters on claimed/en_route/arrived", () => {
    expect(exactLocationAudience(HELPER, [
      row(1, "claimed"), row(2, "en_route"), row(3, "arrived"),
    ]).sort()).toEqual([1, 2, 3]);
  });
  it("excludes open/cancelled/completed/reassigned/altered-helper rows", () => {
    expect(exactLocationAudience(HELPER, [
      row(1, "open"), row(2, "cancelled"), row(3, "completed"),
      row(4, "claimed", 999), row(5, "claimed", null), row(HELPER, "claimed"),
      row(0, "claimed"), row(-1, "en_route"),
    ])).toEqual([]);
  });
  it("dedupes a requester with multiple matched requests", () => {
    expect(exactLocationAudience(HELPER, [row(7, "claimed"), row(7, "arrived")])).toEqual([7]);
  });
});

describe("helper broadcast sanitizer", () => {
  it("strips coordinates, name, heading, speed; keeps id", () => {
    expect(sanitizeHelperBroadcastPayload(
      { id: 10, name: "H", lat: 1, lng: 2, latitude: 1, longitude: 2, heading: 90, speed: 3 },
    )).toEqual({ id: 10 });
  });
});

describe("route wiring (source contract)", () => {
  const users = readFileSync(new URL("../routes/users.ts", import.meta.url), "utf8");
  const hub = readFileSync(new URL("../lib/ws-hub.ts", import.meta.url), "utf8");
  const helpers = readFileSync(new URL("../routes/helpers.ts", import.meta.url), "utf8");
  it("location update sends exact position via sendToUsers, never broadcast", () => {
    expect(users).toContain("sendToUsers(audience");
    expect(users).not.toMatch(/broadcast\(\{\s*type: "helper_location"/);
    expect(users).not.toMatch(/helper_online" : "helper_offline",\s*payload: \{ id: user\.id, name/);
  });
  it("hub sanitizes helper broadcasts fail-closed", () => {
    expect(hub).toContain("sanitizeHelperBroadcastPayload(event.payload)");
  });
  it("helpers/online requires approved account (unapproved gets nothing)", () => {
    expect(helpers).toContain('router.get("/helpers/online", requireAuth, requireApproved,');
  });
});
