import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (4) remainder — admin-panel Finance disposition controls.
// Owner directive (2027-01-02): the ledger reset (benevolence conversion
// via the #201 endpoints + pool reconciliation to $0) must be executable
// from the existing /admin panel's Finance area by any admin session, with
// the app's own session/token handling — the in-app browser cannot attach
// a Bearer token to a raw API call, so the panel is the execution path.
// Both money-changing actions are two-step (arm, then confirm) and report
// exact before/after figures; reads move nothing.
const component = readFileSync(
  new URL("../../components/AdminFinanceDisposition.tsx", import.meta.url),
  "utf8",
);
const admin = readFileSync(new URL("../../pages/admin.tsx", import.meta.url), "utf8");

describe("admin finance disposition controls (§11 item 4 remainder)", () => {
  it("renders inside the Finance (pledges) tab of the existing admin panel", () => {
    expect(admin).toContain("AdminFinanceDisposition");
    const pledgesTab = admin.slice(
      admin.indexOf('activeTab === "pledges"'),
      admin.indexOf('activeTab === "audit"'),
    );
    expect(pledgesTab).toContain("<AdminFinanceDisposition />");
    expect(pledgesTab).toContain("<PoolBalanceBanner />");
  });

  it("wires enumerate + convert to the #201 benevolence disposition endpoints", () => {
    expect(component).toContain('authedFetch("/api/admin/wallet/benevolence-disposition")');
    expect(component).toContain('method: "POST"');
    expect(component).toContain("Enumerate Balances");
    expect(component).toContain("no individual payout, ever");
    // Per-account before/after figures are reported after a conversion.
    expect(component).toContain("balance_before");
    expect(component).toContain("balance_after");
    expect(component).toContain("Total converted this run");
  });

  it("wires pool balance loading + reconcile to the reconciliation endpoints with a stated reason", () => {
    expect(component).toContain('authedFetch("/api/admin/pool/reconciliation")');
    expect(component).toContain("reason: reason.trim()");
    expect(component).toContain("Ledger history is never deleted");
    expect(component).toContain("offset_amount");
    // Pledges/obligations are out of scope for the reset controls.
    expect(component).toContain("never touched here");
  });

  it("requires a two-step arm-then-confirm for both money-changing actions", () => {
    expect(component).toContain("setConvertArmed(true)");
    expect(component).toContain("Confirm Conversion");
    expect(component).toContain("setArmedScope(key)");
    expect(component).toContain("Confirm: post");
    // Reads are plain buttons; only the armed state reveals the confirm.
    expect(component).toContain("convertArmed");
    expect(component).toContain("armedScope");
  });

  it("uses the app's own token handling for every call", () => {
    expect(component).toContain('from "@/lib/auth"');
    expect(component).toContain("Authorization: `Bearer ${tok}`");
  });
});
