import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 item 4 / §14 (adopted 2026-12-31) + the
// 2.8(viii) nav/settings audit: the /dashboard first stat card presented
// benevolence_wallet as a dollar "Niakofa Wallet" balance — benevolence
// as money. The benevolence wallet retires into a private honor record
// (neighbors helped + trust), so the dashboard card is now the Honor
// Record: the neighbors-helped count, linking to the wallet page's
// honor-record view. No dollar figure is derived from benevolence_wallet
// anywhere on the dashboard. This pin covers the dashboard stat row
// only: the helper Received-record tab and the server-side cashout
// retirement resolve with their own item-4/item-6 slices, and
// production balances stay owner-gated.
const dashboard = readFileSync(
  new URL("../../pages/dashboard.tsx", import.meta.url),
  "utf8",
);

describe("dashboard — benevolence is an honor record, not money (§11 item 4)", () => {
  it("first stat card is the Honor Record, not a dollar wallet balance", () => {
    expect(dashboard).toContain('tx("Honor Record")');
    expect(dashboard).not.toContain('tx("Niakofa Wallet")');
    expect(dashboard).not.toContain("benevolence_wallet");
  });

  it("honor record card shows the neighbors-helped count and links to the wallet honor view", () => {
    expect(dashboard).toContain("currentUser.help_count ?? 0");
    expect(dashboard).toContain('setLocation("/wallet")');
  });
});
