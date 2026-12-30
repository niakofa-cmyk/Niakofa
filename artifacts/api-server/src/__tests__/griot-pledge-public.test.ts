import { describe, expect, it } from "@jest/globals";
import {
  griotPledgeAggregate,
  griotPledgeAmountBand,
  serializeGriotPledgeForViewer,
  serializeGriotPledgePublic,
} from "../lib/griot-pledge-public";

const pledge = {
  id: 3,
  from_hub_id: 11,
  amount: "750",
  message: "For the families displaced on the east side — call us",
  pledged_by: 42,
  status: "pledged",
  created_at: "2026-12-30T00:00:00.000Z",
};

describe("griot pledge public privacy", () => {
  it("strips exact amount, message and pledger for the public", () => {
    const out = serializeGriotPledgePublic(pledge);
    expect(out).not.toHaveProperty("amount");
    expect(out).not.toHaveProperty("message");
    expect(out).not.toHaveProperty("pledged_by");
    expect(out.amount_band).toBe("500_to_999");
    expect(out.from_hub_id).toBe(11);
    expect(out.status).toBe("pledged");
  });

  it("keeps the exact row only for a privileged viewer", () => {
    expect(serializeGriotPledgeForViewer(pledge, true)).toEqual(pledge);
    const other = serializeGriotPledgeForViewer(pledge, false);
    expect(other).not.toHaveProperty("message");
    expect(other).not.toHaveProperty("amount");
  });

  it("bands amounts at the documented thresholds", () => {
    expect(griotPledgeAmountBand(0)).toBe("under_100");
    expect(griotPledgeAmountBand(99.99)).toBe("under_100");
    expect(griotPledgeAmountBand(100)).toBe("100_to_499");
    expect(griotPledgeAmountBand(499)).toBe("100_to_499");
    expect(griotPledgeAmountBand(500)).toBe("500_to_999");
    expect(griotPledgeAmountBand(1000)).toBe("1000_to_4999");
    expect(griotPledgeAmountBand(4999)).toBe("1000_to_4999");
    expect(griotPledgeAmountBand(5000)).toBe("5000_plus");
    expect(griotPledgeAmountBand("250")).toBe("100_to_499");
    expect(griotPledgeAmountBand(null)).toBeNull();
    expect(griotPledgeAmountBand("not-a-number")).toBeNull();
    expect(griotPledgeAmountBand(-5)).toBeNull();
  });

  it("exposes exact amounts only as an aggregate", () => {
    expect(
      griotPledgeAggregate([
        { amount: 100.1 },
        { amount: "200.20" },
        { amount: null },
      ]),
    ).toEqual({ pledge_count: 3, total_amount: 300.3 });
    expect(griotPledgeAggregate([])).toEqual({
      pledge_count: 0,
      total_amount: 0,
    });
  });
});
