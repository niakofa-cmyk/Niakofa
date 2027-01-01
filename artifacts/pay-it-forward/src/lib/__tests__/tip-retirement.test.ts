import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 item 6 (adopted 2026-12-31): tips are out —
// helping is never paid, benevolence is an honor record (never money),
// and gratitude routes into the Pay It Forward Fund in the helper's
// honor. The request-detail "Send a Tip" button + TipModal (which moved
// wallet balance via POST /requests/:id/tip-wallet) are removed with
// the server route's retirement, and the wallet page's pending-tip
// banner (populated by the modal's 402 redirect) goes with them. The
// Trip HUD tip button already retired in #165; this pin covers the
// request-detail + wallet remainder.
const requestDetail = readFileSync(
  new URL("../../pages/request-detail.tsx", import.meta.url),
  "utf8",
);
const wallet = readFileSync(
  new URL("../../pages/wallet.tsx", import.meta.url),
  "utf8",
);

describe("tips retired — request detail + wallet (§11 item 6)", () => {
  it("request detail offers no tip button or modal", () => {
    expect(requestDetail).not.toContain("TipModal");
    expect(requestDetail).not.toContain("Send a Tip");
    expect(requestDetail).not.toContain("showTip");
  });

  it("the TipModal component is deleted", () => {
    expect(
      existsSync(new URL("../../components/TipModal.tsx", import.meta.url)),
    ).toBe(false);
  });

  it("wallet page carries no pending-tip banner or tip URL params", () => {
    expect(wallet).not.toContain("pendingTip");
    expect(wallet).not.toContain("tip_amount");
    expect(wallet).not.toContain("Tip pending");
  });

  it("no client surface calls the retired wallet-tip route", () => {
    expect(requestDetail).not.toContain("tip-wallet");
    expect(wallet).not.toContain("tip-wallet");
  });
});
