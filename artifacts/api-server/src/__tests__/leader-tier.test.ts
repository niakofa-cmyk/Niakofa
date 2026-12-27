import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";

let leaderRows: { approved: boolean }[] = [];
const select = jest.fn(() => ({ from: () => ({ where: () => ({ limit: async () => leaderRows }) }) }));
jest.unstable_mockModule("@workspace/db", () => ({ db: { select }, hubCommunityLeadersTable: {} }));
jest.unstable_mockModule("drizzle-orm", () => ({ and: jest.fn(), eq: jest.fn() }));

let neutralize: (id: number, stored: string | null) => Promise<string | null>;
beforeAll(async () => {
  neutralize = (await import("../lib/leader-tier")).tierHistoryWithoutLeaderBonus;
});
afterEach(() => { leaderRows = []; select.mockClear(); delete process.env["FEATURE_DIASPORA"]; });

describe("legacy hub-leader tier while Hubs are deferred", () => {
  it("ignores bonus-reachable tiers for approved leaders only", async () => {
    leaderRows = [{ approved: true }];
    expect(await neutralize(1, "verified")).toBe("member");
    expect(await neutralize(1, "trusted")).toBe("member");
    leaderRows = [];
    expect(await neutralize(2, "trusted")).toBe("trusted");
  });

  it("keeps tiers the bonus could never reach, without a lookup", async () => {
    for (const tier of ["member", "elite", "anchor", null]) expect(await neutralize(1, tier)).toBe(tier);
    expect(select).not.toHaveBeenCalled();
  });

  it("restores the stored tier when Diaspora returns", async () => {
    process.env["FEATURE_DIASPORA"] = "true";
    leaderRows = [{ approved: true }];
    expect(await neutralize(1, "trusted")).toBe("trusted");
  });
});
