import { readFileSync } from "node:fs";
import {
  exactLocationTargets,
  sanitizeHelperBroadcastPayload,
  sanitizeRequestHttpPayload,
  sanitizeRealtimeBroadcastPayload,
  type TrackingHelperState,
  type TrackingRequestRow,
} from "../lib/helper-tracking";
import { fuzzRequestCoordinates } from "../lib/request-location";

const HELPER = 10;
const activeHelper: TrackingHelperState = {
  id: HELPER,
  approval_status: "approved",
  helper_status: "approved",
  helper_mode_active: true,
  is_suspended: false,
  deletion_status: "active",
};
const row = (
  id: number,
  requester_id: number,
  status: string,
  helper_id: number | null = HELPER,
  overrides: Partial<TrackingRequestRow> = {},
): TrackingRequestRow => ({
  id,
  requester_id,
  helper_id,
  status,
  requester_approval_status: "approved",
  requester_is_suspended: false,
  requester_deletion_status: "active",
  ...overrides,
});

describe("exact helper-location audience", () => {
  it("targets each eligible active request by both request and requester", () => {
    expect(exactLocationTargets(activeHelper, [
      row(101, 1, "claimed"),
      row(102, 2, "en_route"),
      row(103, 3, "arrived"),
    ])).toEqual([
      { request_id: 101, requester_id: 1 },
      { request_id: 102, requester_id: 2 },
      { request_id: 103, requester_id: 3 },
    ]);
  });

  it("fails closed for inactive, expired, reassigned, forged, and malformed matches", () => {
    expect(exactLocationTargets(activeHelper, [
      row(1, 1, "open"),
      row(2, 2, "cancelled"),
      row(3, 3, "completed"),
      row(4, 4, "expired"),
      row(5, 5, "claimed", 999),
      row(6, 6, "claimed", null),
      row(7, HELPER, "claimed"),
      row(0, 8, "claimed"),
      row(9, -1, "en_route"),
    ])).toEqual([]);
  });

  it("rejects unapproved, suspended, or deleted requesters", () => {
    expect(exactLocationTargets(activeHelper, [
      row(1, 1, "claimed", HELPER, { requester_approval_status: "pending" }),
      row(2, 2, "en_route", HELPER, { requester_is_suspended: true }),
      row(3, 3, "arrived", HELPER, { requester_deletion_status: "pending_purge" }),
    ])).toEqual([]);
  });

  it("rejects helpers unless approved, online, active, and not suspended", () => {
    const activeRequest = [row(101, 1, "claimed")];
    for (const helper of [
      { ...activeHelper, approval_status: "pending" },
      { ...activeHelper, helper_status: "pending" },
      { ...activeHelper, helper_mode_active: false },
      { ...activeHelper, is_suspended: true },
      { ...activeHelper, deletion_status: "pending_purge" },
    ]) {
      expect(exactLocationTargets(helper, activeRequest)).toEqual([]);
    }
    expect(exactLocationTargets(null, activeRequest)).toEqual([]);
  });

  it("revokes an ambiguous request ID instead of choosing a recipient", () => {
    expect(exactLocationTargets(activeHelper, [
      row(101, 1, "claimed"),
      row(101, 2, "arrived"),
      row(101, 3, "en_route"),
    ])).toEqual([]);
  });
});

describe("realtime location serialization", () => {
  it("removes nested helper coordinates and identity from broadcast payloads", () => {
    expect(JSON.stringify(sanitizeHelperBroadcastPayload({
      id: HELPER,
      name: "Synthetic helper",
      lat: 32.7,
      lng: -97.3,
      location: { latitude: 32.7, longitude: -97.3, heading: 90, speed: 3 },
      history: [{ lat: 32.7, lng: -97.3 }],
    }))).not.toMatch(/32\.7|-97\.3|Synthetic helper|heading|speed/);
  });

  it("sends no location payload in a global tracking broadcast", () => {
    expect(sanitizeRealtimeBroadcastPayload("helper_location", {
      request_id: 101, id: HELPER, lat: 32.7, lng: -97.3,
    })).toEqual({});
  });

  it.each(["helper_online", "helper_offline"])("keeps %s broadcasts ID-only", (type) => {
    const serialized = JSON.stringify(sanitizeRealtimeBroadcastPayload(type, {
      id: HELPER, name: "Synthetic helper", lat: 32.7, lng: -97.3,
    }));
    expect(serialized).toBe(`{"id":${HELPER}}`);
    expect(serialized).not.toMatch(/32\.7|-97\.3|Synthetic helper/);
  });

  it("removes exact helper arrival fixes before request broadcasts and replay persistence", () => {
    const requestPayload = sanitizeRealtimeBroadcastPayload("request_updated", {
      id: 101,
      lat: 32.7,
      lng: -97.3,
      urgency: "low",
      status: "arrived",
      arrival_lat: 32.7,
      arrival_lng: -97.3,
      nested: { arrival_lat: 32.7, arrival_lng: -97.3 },
    }) as Record<string, unknown>;
    expect(requestPayload).toMatchObject(fuzzRequestCoordinates(32.7, -97.3, 101, "low"));
    expect(requestPayload.lat).not.toBe(32.7);
    expect(requestPayload.lng).not.toBe(-97.3);
    expect(requestPayload).not.toHaveProperty("arrival_lat");
    expect(requestPayload).not.toHaveProperty("arrival_lng");
  });

  it("applies the same redaction to already-unified location and request events", () => {
    expect(sanitizeRealtimeBroadcastPayload("unified_event", {
      event_type: "helper.location",
      payload: { id: HELPER, lat: 32.7, lng: -97.3 },
    })).toEqual({ event_type: "helper.location", payload: {} });
    const requestEvent = sanitizeRealtimeBroadcastPayload("unified_event", {
      event_type: "request.status_changed",
      payload: { id: 101, lat: 32.7, lng: -97.3, urgency: "low", arrival_lat: 32.7, arrival_lng: -97.3 },
    }) as { payload: Record<string, unknown> };
    expect(requestEvent.payload.lat).not.toBe(32.7);
    expect(requestEvent.payload.lng).not.toBe(-97.3);
    expect(requestEvent.payload).not.toHaveProperty("arrival_lat");
    expect(requestEvent.payload).not.toHaveProperty("arrival_lng");
  });

  it("strips stored arrival GPS from every nested HTTP request response", () => {
    const response = sanitizeRequestHttpPayload({
      id: 101,
      status: "completed",
      arrival_lat: 32.7,
      arrival_lng: -97.3,
      created_at: new Date("2026-01-01T00:00:00.000Z"),
      children: [{ arrival_lat: 32.7, arrival_lng: -97.3, status: "cancelled" }],
    });
    const serialized = JSON.stringify(response);
    expect(serialized).toBe('{"id":101,"status":"completed","created_at":"2026-01-01T00:00:00.000Z","children":[{"status":"cancelled"}]}');
    expect(serialized).not.toMatch(/32\.7|-97\.3/);
  });
});

describe("route and client contract wiring", () => {
  const users = readFileSync(new URL("../routes/users.ts", import.meta.url), "utf8");
  const requests = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
  const hub = readFileSync(new URL("../lib/ws-hub.ts", import.meta.url), "utf8");
  const helpers = readFileSync(new URL("../routes/helpers.ts", import.meta.url), "utf8");
  const recurring = readFileSync(new URL("../routes/recurring.ts", import.meta.url), "utf8");
  const civic = readFileSync(new URL("../routes/civic.ts", import.meta.url), "utf8");
  const requestTrack = readFileSync(new URL("../../../pay-it-forward/src/pages/request-track.tsx", import.meta.url), "utf8");
  const liveMapCard = readFileSync(new URL("../../../pay-it-forward/src/components/messages/RequestLiveMapCard.tsx", import.meta.url), "utf8");
  const map = readFileSync(new URL("../../../pay-it-forward/src/pages/map.tsx", import.meta.url), "utf8");

  it("queries the matched request and eligible requester, then targets its requester only", () => {
    expect(users).toContain("exactLocationTargets(user, matched)");
    expect(users).toContain(".innerJoin(usersTable, eq(usersTable.id, requestsTable.requester_id))");
    expect(users).toContain("sendToUsers([target.requester_id]");
    expect(users).toContain("request_id: target.request_id");
    expect(users).not.toMatch(/broadcast\(\{\s*type: "helper_location"/);
  });

  it("sanitizes before websocket serialization and durable event persistence", () => {
    expect(hub).toContain("sanitizeRealtimeBroadcastPayload(event.type, event.payload)");
    expect(hub).toMatch(/event = \{ \.\.\.event, payload: sanitizeRealtimeBroadcastPayload/);
  });

  it("keeps helper and arrival coordinates out of non-participant and terminal request responses", () => {
    expect(requests).toContain("sanitizeRequestHttpPayload(body)");
    expect(requests).toContain("Arrival GPS is retained internally");
  });

  it("keeps recurring helper discovery approved, opted-in, and free of raw coordinates", () => {
    expect(recurring).toContain('router.get("/recurring/matched-helpers", requireAuth, requireApproved,');
    expect(recurring).toContain("privacy_live_location");
    expect(recurring).toContain("privacy_profile_visible");
    expect(recurring).toContain("fuzzHelperCoords(h.lat, h.lng, h.id)");
    expect(recurring).not.toContain("return { ...h,");
  });

  it("uses fuzzed helper positions for map distance and ETA responses", () => {
    expect(helpers).toContain("distanceMiles(location.lat, location.lng, fLat, fLng)");
    expect(helpers).not.toContain("distanceMiles(location.lat, location.lng, h.lat!, h.lng!)");
  });

  it("requires the matching request ID in every requester tracking client", () => {
    expect(requestTrack).toContain("loc.request_id === requestId");
    expect(liveMapCard).toContain("payload?.request_id !== request.id");
    expect(map).toContain("loc.request_id !== matchingRoute.requestId");
  });

  it("does not serialize geocoder errors that could contain lookup coordinates", () => {
    expect(civic).toContain('logger.warn({ error_type: errorType }, "Mapbox reverse geocode failed")');
    expect(civic).not.toContain('logger.warn({ err }, "Mapbox reverse geocode failed")');
  });

  it("does not add helper_location to the durable/replay event map", () => {
    expect(hub).not.toMatch(/helper_location\s*:\s*["']/);
  });
});
