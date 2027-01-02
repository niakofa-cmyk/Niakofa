import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Admin header banner pool figure — stale-amount fix (queued after #204).
// During the 2027-01-02 ledger reset the pool was reconciled to $0, but
// the admin header banner kept showing the pre-reconciliation $4.55: the
// banner only replaced its pool state when /api/pool/stats succeeded AND
// the pending-summary fetch also succeeded (a pending-summary failure
// threw before the fresh pool response was processed), and a failed pool
// fetch left the previous amount on screen indefinitely, presented as
// current. The banner's dollar figure may only ever come from the
// response of the current refresh; an unverified figure is cleared.
const banner = readFileSync(
  new URL("../../components/AdminLiveBanner.tsx", import.meta.url),
  "utf8",
);

describe("admin live banner pool figure (stale amount fix)", () => {
  it("reads the pool figure from the live /api/pool/stats ledger totals", () => {
    expect(banner).toContain('fetch("/api/pool/stats"');
    expect(banner).toContain("pool.balance.toFixed(2)");
  });

  it("processes the pool response before the pending-summary result can throw", () => {
    const poolHandledAt = banner.indexOf("if (poolRes.ok)");
    const pendingThrowAt = banner.indexOf('if (!pendingRes.ok) throw');
    expect(poolHandledAt).toBeGreaterThan(-1);
    expect(pendingThrowAt).toBeGreaterThan(-1);
    expect(poolHandledAt).toBeLessThan(pendingThrowAt);
  });

  it("clears the pool figure whenever a refresh cannot verify it", () => {
    // A verified response marks the figure fresh; the finally block drops
    // any figure this refresh did not verify (non-OK pool response,
    // failed fetch, or aborted parse) instead of showing a stale amount.
    expect(banner).toContain("poolVerified = true");
    expect(banner).toContain("if (!poolVerified) setPool(null);");
  });

  it("renders the pool alert and status line only from a live pool state", () => {
    expect(banner).toContain("const poolAtRisk = pool != null");
    expect(banner).toContain("{poolAtRisk && pool && (");
    expect(banner).toContain("{pool && <span");
  });
});
