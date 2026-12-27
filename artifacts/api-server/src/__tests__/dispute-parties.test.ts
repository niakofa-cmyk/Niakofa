import { resolveDisputeCounterparty } from "../lib/dispute-parties";

describe("resolveDisputeCounterparty", () => {
  it("derives the helper as counterparty for a requester-filed dispute", () => {
    expect(
      resolveDisputeCounterparty({ openedBy: 1, requesterId: 1, helperId: 2 }),
    ).toEqual({ ok: true, againstUser: 2 });
  });

  it("derives the requester as counterparty for a helper-filed dispute", () => {
    expect(
      resolveDisputeCounterparty({ openedBy: 2, requesterId: 1, helperId: 2 }),
    ).toEqual({ ok: true, againstUser: 1 });
  });

  it("rejects naming a third party who is not in the request", () => {
    expect(
      resolveDisputeCounterparty({
        openedBy: 1,
        requesterId: 1,
        helperId: 2,
        claimedAgainstUser: 99,
      }).ok,
    ).toBe(false);
  });

  it("rejects naming yourself", () => {
    expect(
      resolveDisputeCounterparty({
        openedBy: 1,
        requesterId: 1,
        helperId: 2,
        claimedAgainstUser: 1,
      }).ok,
    ).toBe(false);
  });

  it("rejects a non-participant filer", () => {
    expect(
      resolveDisputeCounterparty({ openedBy: 99, requesterId: 1, helperId: 2 }).ok,
    ).toBe(false);
  });

  it("allows a null counterparty when no helper was ever assigned, but rejects inventing one", () => {
    expect(
      resolveDisputeCounterparty({ openedBy: 1, requesterId: 1, helperId: null }),
    ).toEqual({ ok: true, againstUser: null });
    expect(
      resolveDisputeCounterparty({
        openedBy: 1,
        requesterId: 1,
        helperId: null,
        claimedAgainstUser: 99,
      }).ok,
    ).toBe(false);
  });
});
