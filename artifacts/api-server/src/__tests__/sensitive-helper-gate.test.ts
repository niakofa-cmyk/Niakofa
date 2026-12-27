import { evaluateSensitiveHelperGate } from "@workspace/trust-tiers";

describe("evaluateSensitiveHelperGate", () => {
  it("blocks a new member with no identity clearance on both requirements", () => {
    const gate = evaluateSensitiveHelperGate({
      trust_score: 50,
      help_count: 0,
      identity_verified: false,
      background_check_status: "not_started",
    });
    expect(gate.allowed).toBe(false);
    expect(gate.tier).toBe("member");
    expect(gate.identity_cleared).toBe(false);
    expect(gate.missing).toHaveLength(2);
  });

  it("blocks a Verified-tier helper who has no ID/background clearance", () => {
    const gate = evaluateSensitiveHelperGate({
      trust_score: 60,
      help_count: 5,
      identity_verified: false,
      background_check_status: "pending",
    });
    expect(gate.allowed).toBe(false);
    expect(gate.tier).toBe("verified");
    expect(gate.missing).toHaveLength(1);
    expect(gate.missing[0]).toContain("identity verification");
  });

  it("blocks an identity-verified helper below Verified tier", () => {
    const gate = evaluateSensitiveHelperGate({
      trust_score: 50,
      help_count: 2,
      identity_verified: true,
      background_check_status: "not_started",
    });
    expect(gate.allowed).toBe(false);
    expect(gate.identity_cleared).toBe(true);
    expect(gate.missing).toHaveLength(1);
    expect(gate.missing[0]).toContain("Verified Helper tier");
  });

  it("allows Verified tier + identity verified", () => {
    const gate = evaluateSensitiveHelperGate({
      trust_score: 60,
      help_count: 5,
      identity_verified: true,
      background_check_status: "not_started",
    });
    expect(gate.allowed).toBe(true);
    expect(gate.missing).toEqual([]);
  });

  it("allows Verified tier via trust score + passed background check instead of ID", () => {
    const gate = evaluateSensitiveHelperGate({
      trust_score: 85,
      help_count: 0,
      identity_verified: false,
      background_check_status: "passed",
    });
    expect(gate.allowed).toBe(true);
    expect(gate.identity_cleared).toBe(true);
  });

  it("treats null fields as not cleared", () => {
    const gate = evaluateSensitiveHelperGate({
      trust_score: null,
      help_count: null,
      identity_verified: null,
      background_check_status: null,
    });
    expect(gate.allowed).toBe(false);
    expect(gate.missing).toHaveLength(2);
  });
});
