import { toParticipantRequest } from "../lib/request-participant-public";

const row = {
  id: 10,
  title: "TEST",
  status: "claimed",
  requester_id: 1,
  helper_id: 2,
  lat: 32.75,
  lng: -97.33,
  geog: "0101000020E6100000",
  arrival_lat: 32.76,
  arrival_lng: -97.34,
  hardship_note: "private hardship detail",
  hardship_requested_at: new Date("2026-12-27T00:00:00Z"),
  pledge_amount: 50,
  pledge_paid: 10,
  pledge_status: "defaulted",
  travel_authorization_required: true,
  travel_authorization_status: "authorized",
  travel_authorization_intent_id: "pi_secret",
  travel_authorization_max_cents: 1500,
  travel_authorization_captured_cents: 0,
  travel_authorization_expires_at: new Date("2026-12-28T00:00:00Z"),
  client_request_id: "client-op-key",
  completion_operation_key: "completion-op-key",
  moderation_status: "approved",
  moderation_reason: "internal heuristic detail",
  expiry_nudge_sent_at: new Date("2026-12-27T00:00:00Z"),
  nia_checkin_sent_at: null,
};

describe("toParticipantRequest", () => {
  it("helper never receives requester hardship, pledge, or travel-auth internals", () => {
    const out = toParticipantRequest(row, "helper");
    for (const key of [
      "hardship_note",
      "hardship_requested_at",
      "pledge_paid",
      "pledge_status",
      "travel_authorization_intent_id",
      "travel_authorization_max_cents",
      "travel_authorization_captured_cents",
      "travel_authorization_expires_at",
      "client_request_id",
      "completion_operation_key",
      "moderation_reason",
      "geog",
      "arrival_lat",
      "arrival_lng",
      "expiry_nudge_sent_at",
      "nia_checkin_sent_at",
    ]) {
      expect(out).not.toHaveProperty(key);
    }
    // Operational fields the helper page needs stay.
    expect(out.title).toBe("TEST");
    expect(out.lat).toBe(32.75);
    expect(out.pledge_amount).toBe(50);
    expect(out.travel_authorization_required).toBe(true);
    expect(out.travel_authorization_status).toBe("authorized");
  });

  it("requester keeps their own hardship/pledge fields but not internals", () => {
    const out = toParticipantRequest(row, "requester");
    expect(out.hardship_note).toBe("private hardship detail");
    expect(out.pledge_paid).toBe(10);
    expect(out.pledge_status).toBe("defaulted");
    expect(out.travel_authorization_max_cents).toBe(1500);
    expect(out).not.toHaveProperty("travel_authorization_intent_id");
    expect(out).not.toHaveProperty("completion_operation_key");
    expect(out).not.toHaveProperty("moderation_reason");
    expect(out).not.toHaveProperty("geog");
    expect(out).not.toHaveProperty("arrival_lat");
    expect(out).not.toHaveProperty("arrival_lng");
  });

  it("admin keeps the full row", () => {
    expect(toParticipantRequest(row, "admin")).toEqual(row);
  });
});
