import { readFileSync } from "node:fs";
import {
  exactLocationTargets,
  canViewExactEmergencyRequestLocation,
  containsEmergencyRequestLocation,
  sanitizeHelperBroadcastPayload,
  sanitizeRequestHttpPayload,
  sanitizeRealtimeBroadcastPayload,
  sanitizeTargetedRealtimePayload,
  type EmergencyRequestLocationViewer,
  type TrackingHelperState,
  type TrackingRequestRow,
} from "../lib/helper-tracking";
import { fuzzRequestCoordinates } from "../lib/request-location";

const HELPER = 10;
function exactLocationFieldPattern(field: string, value: number): RegExp {
  const escapedValue = String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`"${field}":${escapedValue}(?=[,}])`);
}

function expectNoSerializedExactLocation(serialized: string, lat: number, lng: number): void {
  expect(serialized).not.toMatch(exactLocationFieldPattern("lat", lat));
  expect(serialized).not.toMatch(exactLocationFieldPattern("lng", lng));
}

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

  it("strips private request row fields from realtime payloads", () => {
    const sanitized = sanitizeRealtimeBroadcastPayload("request_updated", {
      id: 101,
      title: "Groceries",
      status: "claimed",
      urgency: "low",
      lat: 32.7,
      lng: -97.3,
      pledge_amount: 40,
      hardship_note: "private hardship detail",
      travel_authorization_intent_id: "pi_secret",
      travel_authorization_max_cents: 1500,
      client_request_id: "op-key",
      completion_operation_key: "done-key",
      moderation_status: "pending",
      moderation_reason: "spam",
      pledge_paid: 12,
      pledge_status: "active",
      last_helper_cancel_reason: "request_changed",
      geog: "0101000020E6100000",
    }) as Record<string, unknown>;
    expect(sanitized.title).toBe("Groceries");
    expect(sanitized.pledge_amount).toBe(40);
    for (const key of [
      "hardship_note", "travel_authorization_intent_id", "travel_authorization_max_cents",
      "client_request_id", "completion_operation_key", "moderation_status",
      "moderation_reason", "pledge_paid", "pledge_status",
      "last_helper_cancel_reason", "geog",
    ]) {
      expect(sanitized).not.toHaveProperty(key);
    }
    expect(JSON.stringify(sanitized)).not.toMatch(/pi_secret|private hardship/);
  });

  it("strips amounts, balances, and Stripe ids from financial broadcasts but not targeted notices", () => {
    for (const type of ["payout_sent", "wallet_cashout", "pledge_paid", "tip_paid", "payment_completed", "payment_refunded", "payouts_enabled"]) {
      const sanitized = sanitizeRealtimeBroadcastPayload(type, {
        request_id: 101,
        helper_id: 7,
        requester_id: 8,
        user_id: 8,
        userId: 8,
        payment_intent_id: "pi_secret",
        request_title: "Groceries for my family",
        scheduled_date: "2027-01-15",
        amount: 42.5,
        new_balance: 10,
        transfer_id: "tr_secret",
        paymentIntentId: "pi_secret",
        cashout_id: 9,
      }) as Record<string, unknown>;
      expect(sanitized.request_id).toBe(101);
      expect(JSON.stringify(sanitized)).not.toMatch(/42\.5|tr_secret|pi_secret|Groceries|2027-01-15/);
      for (const key of [
        "helper_id", "requester_id", "user_id", "userId", "payment_intent_id", "request_title",
        "scheduled_date", "new_balance", "cashout_id",
      ]) {
        expect(sanitized).not.toHaveProperty(key);
      }
    }
    const targeted = sanitizeTargetedRealtimePayload("payment_completed", {
      tip_amount_cents: 500,
      request_id: 101,
    });
    expect(targeted).toEqual({ tip_amount_cents: 500, request_id: 101 });
    // The payer's targeted pledge notice keeps amount/title/schedule.
    const targetedPledge = sanitizeTargetedRealtimePayload("pledge_paid", {
      request_id: 101,
      amount: 42.5,
      request_title: "Groceries for my family",
    });
    expect(targetedPledge).toEqual({
      request_id: 101,
      amount: 42.5,
      request_title: "Groceries for my family",
    });
  });

  it("fuzzes emergency destinations in both legacy and targeted request events", () => {
    const emergency = {
      id: 101,
      requester_id: 1,
      helper_id: null,
      status: "open",
      urgency: "emergency",
      lat: 32.7,
      lng: -97.3,
    };
    const expected = fuzzRequestCoordinates(emergency.lat, emergency.lng, emergency.id, emergency.urgency);
    for (const safePayload of [
      sanitizeRealtimeBroadcastPayload("request_updated", emergency),
      sanitizeTargetedRealtimePayload("request_updated", emergency),
    ]) {
      const serialized = JSON.stringify(safePayload);
      expectNoSerializedExactLocation(serialized, emergency.lat, emergency.lng);
      expect(safePayload).toMatchObject(expected);
    }
    expect(sanitizeTargetedRealtimePayload("helper_location", {
      request_id: 101, id: HELPER, lat: 32.7, lng: -97.3,
    })).toEqual({ request_id: 101, id: HELPER, lat: 32.7, lng: -97.3 });
  });

  it("removes exact emergency coordinates when the request identity is missing or invalid", () => {
    for (const id of [undefined, 0, -1, 1.5]) {
      const sanitized = sanitizeRealtimeBroadcastPayload("request_updated", {
        id,
        urgency: "emergency",
        lat: 32.7,
        lng: -97.3,
      });
      expect(JSON.stringify(sanitized)).not.toMatch(/32\.7|-97\.3/);
    }
    const alteredRequestId = sanitizeTargetedRealtimePayload("request_updated", {
      id: 999,
      requester_id: 1,
      helper_id: HELPER,
      status: "claimed",
      urgency: "emergency",
      lat: 32.7,
      lng: -97.3,
    });
    expectNoSerializedExactLocation(JSON.stringify(alteredRequestId), 32.7, -97.3);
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

  it("keeps exact emergency coordinates only for the requester, active admin, or matched active helper", () => {
    const request = {
      id: 101,
      requester_id: 1,
      helper_id: HELPER,
      status: "claimed",
      urgency: "emergency",
    };
    const activeViewer: EmergencyRequestLocationViewer = {
      id: HELPER,
      is_admin: false,
      approval_status: "approved",
      is_suspended: false,
      deletion_status: "active",
      trust_score: 0,
    };
    expect(canViewExactEmergencyRequestLocation(request, { ...activeViewer, id: 1 })).toBe(true);
    expect(canViewExactEmergencyRequestLocation(request, activeViewer)).toBe(true);
    expect(canViewExactEmergencyRequestLocation(request, { ...activeViewer, id: 2 })).toBe(false);
    expect(canViewExactEmergencyRequestLocation(request, {
      ...activeViewer,
      id: 2,
      is_admin: true,
    })).toBe(true);

    for (const status of ["open", "cancelled", "completed", "expired"]) {
      expect(canViewExactEmergencyRequestLocation({ ...request, status }, activeViewer)).toBe(false);
    }
    for (const viewer of [
      { ...activeViewer, approval_status: "pending" },
      { ...activeViewer, is_suspended: true },
      { ...activeViewer, deletion_status: "pending_purge" },
      { ...activeViewer, trust_score: -1 },
    ]) {
      expect(canViewExactEmergencyRequestLocation(request, viewer)).toBe(false);
    }
    expect(canViewExactEmergencyRequestLocation(request, {
      ...activeViewer,
      id: request.requester_id,
      approval_status: "pending",
    })).toBe(false);
    expect(canViewExactEmergencyRequestLocation({ ...request, id: 0 }, activeViewer)).toBe(false);
    expect(canViewExactEmergencyRequestLocation(request, null)).toBe(false);
  });

  it("sanitizes HTTP emergency locations by viewer and fails closed for missing identities", () => {
    const source = {
      id: 101,
      requester_id: 1,
      helper_id: HELPER,
      status: "claimed",
      urgency: "emergency",
      lat: 32.7,
      lng: -97.3,
    };
    const unrelated: EmergencyRequestLocationViewer = {
      id: 2,
      is_admin: false,
      approval_status: "approved",
      is_suspended: false,
      deletion_status: "active",
      trust_score: 0,
    };
    const approximate = sanitizeRequestHttpPayload(source, unrelated) as typeof source;
    expectNoSerializedExactLocation(JSON.stringify(approximate), source.lat, source.lng);
    expect(approximate).toMatchObject(fuzzRequestCoordinates(source.lat, source.lng, source.id, "emergency"));
    expect(sanitizeRequestHttpPayload(source, { ...unrelated, id: 1 })).toMatchObject(source);
    expect(sanitizeRequestHttpPayload(source, {
      ...unrelated,
      id: HELPER,
    })).toMatchObject(source);
    const missingIdentity = sanitizeRequestHttpPayload({
      urgency: "emergency",
      lat: source.lat,
      lng: source.lng,
    }, unrelated);
    expect(JSON.stringify(missingIdentity)).not.toMatch(/32\.7|-97\.3/);
    expect(containsEmergencyRequestLocation([source])).toBe(true);
    expect(containsEmergencyRequestLocation({ id: 101, urgency: "low", lat: 32.7, lng: -97.3 })).toBe(false);
  });
});

describe("route and client contract wiring", () => {
  const users = readFileSync(new URL("../routes/users.ts", import.meta.url), "utf8");
  const requests = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
  const hub = readFileSync(new URL("../lib/ws-hub.ts", import.meta.url), "utf8");
  const helpers = readFileSync(new URL("../routes/helpers.ts", import.meta.url), "utf8");
  const recurring = readFileSync(new URL("../routes/recurring.ts", import.meta.url), "utf8");
  const civic = readFileSync(new URL("../routes/civic.ts", import.meta.url), "utf8");
  const navigation = readFileSync(new URL("../routes/navigation.ts", import.meta.url), "utf8");
  const push = readFileSync(new URL("../routes/push.ts", import.meta.url), "utf8");
  const niaContext = readFileSync(new URL("../routes/nia-context.ts", import.meta.url), "utf8");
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
    expect(hub).toContain("sanitizeTargetedRealtimePayload(event.type, event.payload)");
    expect(hub).toMatch(/event = \{ \.\.\.event, payload: sanitizeRealtimeBroadcastPayload/);
    expect(hub).not.toMatch(/(?:socket|client|wss|namespace)\.join\s*\(/);
  });

  it("keeps helper and arrival coordinates out of non-participant and terminal request responses", () => {
    expect(requests).toContain("sanitizeRequestHttpPayload(body, viewer");
    expect(requests).toContain("type EmergencyRequestLocationViewer");
    expect(requests).toContain("Arrival GPS is retained internally");
  });

  it("does not log emergency coordinates through geospatial or navigation errors", () => {
    expect(requests).not.toContain('logger.warn({ err: geoErr }, "nearby: PostGIS unavailable');
    expect(push).not.toContain('logger.warn({ err: geoErr }, "sendPushToNearbyHelpers');
    expect(navigation).not.toMatch(/logger\.(warn|error)\(\{\s*start_lat/);
    expect(navigation).not.toContain('logger.error({ err }, "Mapbox directions API error")');
  });

  it("uses approximate emergency pins for Nia nearby counts", () => {
    expect(niaContext).toContain("fuzzRequestCoordinates(r.lat, r.lng, r.id, r.urgency)");
    expect(niaContext).toContain("distanceMiles(lat, lng, location.lat, location.lng)");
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
