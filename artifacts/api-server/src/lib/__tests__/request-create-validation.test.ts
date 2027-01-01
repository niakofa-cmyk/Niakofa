import { validateRequestCreateFields } from "../request-create-validation";

const valid = { title: "Groceries for my neighbor", lat: 32.75, lng: -97.33 };

describe("validateRequestCreateFields", () => {
  it("accepts a normal request, with and without amounts", () => {
    expect(validateRequestCreateFields(valid)).toBeNull();
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: 25.5 })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, pledge_amount: 10_000 })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: null })).toBeNull();
  });

  it("rejects empty, whitespace-only, and overlong titles", () => {
    expect(validateRequestCreateFields({ ...valid, title: "" })).toMatch(/too short/);
    expect(validateRequestCreateFields({ ...valid, title: "   " })).toMatch(/too short/);
    expect(validateRequestCreateFields({ ...valid, title: "x".repeat(81) })).toMatch(/too long/);
  });

  it("rejects coordinates off the planet", () => {
    expect(validateRequestCreateFields({ ...valid, lat: 91 })).toMatch(/pickup location/);
    expect(validateRequestCreateFields({ ...valid, lat: Number.NaN })).toMatch(/pickup location/);
    expect(validateRequestCreateFields({ ...valid, lng: -181 })).toMatch(/pickup location/);
    expect(validateRequestCreateFields({ ...valid, lng: Number.POSITIVE_INFINITY })).toMatch(/pickup location/);
  });

  it("rejects the 0,0 placeholder as a missing pickup location", () => {
    expect(validateRequestCreateFields({ ...valid, lat: 0, lng: 0 })).toMatch(/pickup location/);
    expect(validateRequestCreateFields({ ...valid, lat: 0 })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, lng: 0 })).toBeNull();
  });

  it("rejects negative, zero, and huge amounts", () => {
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: -50 })).toMatch(/greater than \$0/);
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: 0 })).toMatch(/greater than \$0/);
    expect(validateRequestCreateFields({ ...valid, pledge_amount: -1 })).toMatch(/Pledge amount/);
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: 1_000_000 })).toMatch(/\$10,000 or less/);
  });

  it("rejects sub-cent amounts that would drift from the Stripe charge", () => {
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: 10.005 })).toMatch(/whole number of cents/);
    expect(validateRequestCreateFields({ ...valid, pledge_amount: 10.999 })).toMatch(/Pledge amount.*whole number of cents/);
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: 19.99 })).toBeNull();
  });

  it("enforces the $5 Pay Now floor only on immediate payments", () => {
    expect(validateRequestCreateFields({ ...valid, payment_type: "immediate", pay_it_forward_amount: 4.99 })).toMatch(/start at \$5/);
    expect(validateRequestCreateFields({ ...valid, payment_type: "immediate", pay_it_forward_amount: 0.5 })).toMatch(/Pay It Forward or Goodwill/);
    expect(validateRequestCreateFields({ ...valid, payment_type: "immediate", pay_it_forward_amount: 5 })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, payment_type: "immediate", pay_it_forward_amount: 25 })).toBeNull();
    // Exempt pathways: PIF pledges and Goodwill carry no Pay Now floor.
    expect(validateRequestCreateFields({ ...valid, payment_type: "pay_it_forward", pay_it_forward_amount: 2 })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, payment_type: "goodwill" })).toBeNull();
    // No payment type (e.g. civic portal) and no amount stay unfloored.
    expect(validateRequestCreateFields({ ...valid, pay_it_forward_amount: 2 })).toBeNull();
  });

  it("requires an amount on Pay Now so no unfunded paid request broadcasts", () => {
    // Secured-funding stacking (payment redesign item 1): a Pay Now
    // request with no amount has no secured fund behind it; unfunded
    // help must post explicitly as Goodwill or Pay It Forward.
    expect(validateRequestCreateFields({ ...valid, payment_type: "immediate" })).toMatch(/Pay Now needs an amount/);
    expect(validateRequestCreateFields({ ...valid, payment_type: "immediate", pay_it_forward_amount: null })).toMatch(/Goodwill/);
    // The exempt $0 pathways stay open without any amount.
    expect(validateRequestCreateFields({ ...valid, payment_type: "pay_it_forward" })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, payment_type: "goodwill", pay_it_forward_amount: null })).toBeNull();
    expect(validateRequestCreateFields({ ...valid })).toBeNull();
  });

  it("no longer caps Pay It Forward amounts at a pool-front bound (§11 item 3 slice 5)", () => {
    // The $30 front cap sized a PIF request by the amount the pool would
    // front at completion; completion fronts nothing under cost
    // coverage, so amounts above $30 validate — the generic ceiling
    // still applies to every payment type.
    expect(validateRequestCreateFields({ ...valid, payment_type: "pay_it_forward", pay_it_forward_amount: 30.01 })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, payment_type: "pay_it_forward", pledge_amount: 75 })).toBeNull();
    expect(validateRequestCreateFields({ ...valid, payment_type: "pay_it_forward", pay_it_forward_amount: 10_000.01 })).toMatch(/or less/);
  });

  it("rejects overlong description and neighborhood", () => {
    expect(validateRequestCreateFields({ ...valid, description: "x".repeat(5_001) })).toMatch(/Description/);
    expect(validateRequestCreateFields({ ...valid, neighborhood: "x".repeat(121) })).toMatch(/Neighborhood/);
  });
});
