import { toPublicNearbyRequest } from "../lib/request-nearby-public";

describe("toPublicNearbyRequest", () => {
  it("returns only allowlisted discovery fields", () => {
    const row = {
      id: 7,
      title: "Groceries",
      description: "Two bags",
      category: "errands",
      urgency: "high",
      status: "open",
      payment_type: "pay_it_forward",
      requester_id: 3,
      helper_id: null,
      lat: 32.75,
      lng: -97.33,
      neighborhood: "Southside",
      pay_it_forward_amount: 20,
      created_at: "2026-12-27T00:00:00.000Z",
      estimated_hours: 1,
      photo_url: null,
      distance_miles: 1.5,
      requester_name: "A",
      requester_avatar: null,
      // Internal / sensitive columns that must never reach the public feed:
      geog: "0101000020E6100000exactpoint",
      hardship_note: "private hardship details",
      hardship_requested_at: "2026-12-01T00:00:00.000Z",
      travel_authorization_intent_id: "pi_secret",
      travel_authorization_max_cents: 1500,
      client_request_id: "client-key",
      completion_operation_key: "completion-key",
      moderation_status: "pending",
      moderation_reason: "matched blocked content pattern",
      pledge_amount: 20,
      pledge_paid: 5,
      pledge_status: "active",
      arrival_lat: 32.751,
      arrival_lng: -97.331,
      last_helper_cancel_reason: "request_changed",
      last_cancelled_by_helper_id: 9,
      business_id: 2,
      government_sponsor_id: 4,
      hub_id: 6,
    };

    const out = toPublicNearbyRequest(row);

    expect(out.id).toBe(7);
    expect(out.estimated_duration_min).toBe(5);
    expect(out.helper_name).toBeNull();
    for (const key of [
      "pay_it_forward_amount",
      "geog",
      "hardship_note",
      "hardship_requested_at",
      "travel_authorization_intent_id",
      "travel_authorization_max_cents",
      "client_request_id",
      "completion_operation_key",
      "moderation_status",
      "moderation_reason",
      "pledge_amount",
      "pledge_paid",
      "pledge_status",
      "arrival_lat",
      "arrival_lng",
      "last_helper_cancel_reason",
      "last_cancelled_by_helper_id",
      "business_id",
      "government_sponsor_id",
      "hub_id",
    ]) {
      expect(out).not.toHaveProperty(key);
    }
    expect(JSON.stringify(out)).not.toContain("pi_secret");
    expect(JSON.stringify(out)).not.toContain("private hardship");
  });
});

import { toNonParticipantRequest } from "../lib/request-nearby-public";

describe("toNonParticipantRequest", () => {
  it("returns only allowlisted fields for authenticated non-participants", () => {
    const row = {
      id: 11,
      title: "Urgent ride",
      description: "To clinic",
      category: "transport",
      urgency: "emergency",
      status: "open",
      payment_type: "pay_it_forward",
      requester_id: 3,
      helper_id: null,
      lat: 32.751,
      lng: -97.331,
      neighborhood: "Southside",
      pay_it_forward_amount: null,
      pledge_amount: 25,
      created_at: "2026-12-27T00:00:00.000Z",
      claimed_at: null,
      completed_at: null,
      cancelled_at: null,
      updated_at: null,
      estimated_hours: 1,
      photo_url: null,
      // Private columns that must never reach a non-participant:
      geog: "0101000020E6100000exactpoint",
      hardship_note: "private hardship details",
      hardship_requested_at: "2026-12-01T00:00:00.000Z",
      travel_authorization_intent_id: "pi_secret",
      travel_authorization_status: "authorized",
      travel_authorization_max_cents: 1500,
      travel_authorization_captured_cents: 0,
      client_request_id: "client-key",
      completion_operation_key: "completion-key",
      moderation_status: "pending",
      moderation_reason: "matched blocked content pattern",
      pledge_paid: 5,
      pledge_status: "active",
      arrival_lat: 32.7511,
      arrival_lng: -97.3311,
      arrived_at: "2026-12-27T01:00:00.000Z",
      last_helper_cancel_reason: "request_changed",
      last_cancelled_by_helper_id: 9,
      helper_cancelled_at: "2026-12-27T02:00:00.000Z",
      cancel_choice_deadline: "2026-12-27T03:00:00.000Z",
      rematch_deadline: "2026-12-27T03:15:00.000Z",
      cancellation_policy_version: "v1",
      business_id: 2,
      government_sponsor_id: 4,
      hub_id: 6,
      voice_activated: true,
      nia_checkin_sent_at: "2026-12-27T04:00:00.000Z",
      expiry_nudge_sent_at: "2026-12-27T05:00:00.000Z",
      no_show_notified_at: null,
    };

    const out = toNonParticipantRequest(row, {
      requester_name: "A",
      requester_avatar: null,
      helper_name: null,
      requester_goodwill_score: null,
    });

    expect(out.id).toBe(11);
    expect(out.pledge_amount).toBe(25);
    expect(out.lat).toBe(32.751);
    expect(out.distance_miles).toBeNull();
    for (const key of [
      "geog", "hardship_note", "hardship_requested_at",
      "travel_authorization_intent_id", "travel_authorization_status",
      "travel_authorization_max_cents", "travel_authorization_captured_cents",
      "client_request_id", "completion_operation_key",
      "moderation_status", "moderation_reason",
      "pledge_paid", "pledge_status",
      "arrival_lat", "arrival_lng", "arrived_at",
      "last_helper_cancel_reason", "last_cancelled_by_helper_id",
      "helper_cancelled_at", "cancel_choice_deadline", "rematch_deadline",
      "cancellation_policy_version", "business_id", "government_sponsor_id",
      "hub_id", "voice_activated", "nia_checkin_sent_at",
      "expiry_nudge_sent_at", "no_show_notified_at",
    ]) {
      expect(out).not.toHaveProperty(key);
    }
    expect(JSON.stringify(out)).not.toContain("pi_secret");
    expect(JSON.stringify(out)).not.toContain("private hardship");
  });
});
