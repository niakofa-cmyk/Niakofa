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
