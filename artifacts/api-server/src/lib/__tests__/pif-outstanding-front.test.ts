import {
  findOutstandingPifFront,
  isOutstandingPifFront,
  type PifFrontCandidate,
} from "../pif-outstanding-front";

const base: PifFrontCandidate = {
  status: "open",
  pledge_status: "active",
  pay_it_forward_amount: 25,
  pledge_amount: 25,
  pledge_paid: 0,
};

describe("isOutstandingPifFront", () => {
  it("counts a live in-flight PIF request as an outstanding front", () => {
    for (const status of ["open", "claimed", "en_route", "arrived", "helper_cancelled_pending_choice"]) {
      expect(isOutstandingPifFront({ ...base, status })).toBe(true);
    }
  });

  it("counts a completed PIF request with an unpaid pledge balance", () => {
    expect(isOutstandingPifFront({ ...base, status: "completed" })).toBe(true);
    expect(isOutstandingPifFront({ ...base, status: "completed", pledge_paid: 10 })).toBe(true);
    expect(isOutstandingPifFront({ ...base, status: "completed", pledge_status: "defaulted" })).toBe(true);
  });

  it("does not count resolved pledges", () => {
    expect(isOutstandingPifFront({ ...base, status: "completed", pledge_paid: 25 })).toBe(false);
    expect(isOutstandingPifFront({ ...base, status: "completed", pledge_status: "repaid" })).toBe(false);
    expect(isOutstandingPifFront({ ...base, status: "completed", pledge_status: "forgiven" })).toBe(false);
    expect(isOutstandingPifFront({ ...base, status: "completed", pledge_status: "written_off" })).toBe(false);
  });

  it("does not count cancelled requests or $0 fronts", () => {
    expect(isOutstandingPifFront({ ...base, status: "cancelled" })).toBe(false);
    expect(isOutstandingPifFront({ ...base, pay_it_forward_amount: 0, pledge_amount: 0 })).toBe(false);
    expect(isOutstandingPifFront({ ...base, pay_it_forward_amount: null, pledge_amount: null })).toBe(false);
  });

  it("reads the front from pledge_amount when pay_it_forward_amount is null (legacy rows)", () => {
    expect(isOutstandingPifFront({ ...base, pay_it_forward_amount: null })).toBe(true);
    expect(
      isOutstandingPifFront({ ...base, status: "completed", pay_it_forward_amount: null, pledge_amount: 20, pledge_paid: 20 }),
    ).toBe(false);
  });
});

describe("findOutstandingPifFront", () => {
  it("returns the first outstanding front and null when none", () => {
    const resolved = { ...base, id: 1, status: "completed", pledge_paid: 25 };
    const outstanding = { ...base, id: 2, status: "completed" };
    expect(findOutstandingPifFront([resolved, outstanding])?.id).toBe(2);
    expect(findOutstandingPifFront([resolved])).toBeNull();
    expect(findOutstandingPifFront([])).toBeNull();
  });
});
