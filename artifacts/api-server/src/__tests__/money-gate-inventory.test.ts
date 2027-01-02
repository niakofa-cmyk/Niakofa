import { describe, expect, it } from "@jest/globals";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Money-gate coverage closure (2027-01-02) — the Stripe-write inventory.
// The Jan 2 panel audit found two Stripe writes outside the gate
// perimeter (the scheduler cashout-reconciliation probe, which CREATES
// a transfer when the original never reached Stripe, and the griot hub
// pledge PaymentIntent). This test makes the inventory complete by
// construction: it scans every API-server source file for Stripe write
// calls and fails if the set differs from the inventory below — a new
// write cannot land ungated (or undocumented) by accident. Every entry
// is covered as documented in middlewares/money-gate.ts: route-gated,
// service-gated, worker/scheduler-gated, or the webhook exception.

// "transfers.create" must not match the prefix of createReversal.
const WRITE_PATTERNS: { name: string; regex: RegExp }[] = [
  { name: "transfers.create", regex: /transfers\.create\b(?!Reversal)/ },
  { name: "transfers.createReversal", regex: /transfers\.createReversal\b/ },
  { name: "paymentIntents.create", regex: /paymentIntents\.create\b/ },
  { name: "paymentIntents.capture", regex: /paymentIntents\.capture\b/ },
  { name: "paymentIntents.cancel", regex: /paymentIntents\.cancel\b/ },
  { name: "refunds.create", regex: /refunds\.create\b/ },
  { name: "accounts.create", regex: /accounts\.create\b/ },
  { name: "accountLinks.create", regex: /accountLinks\.create\b/ },
  { name: "payouts.create", regex: /payouts\.create\b/ },
];

const INVENTORY: Record<string, string[]> = {
  "lib/cancellation-settlement.ts": [
    "paymentIntents.cancel",
    "paymentIntents.capture",
    "refunds.create",
    "transfers.createReversal",
  ],
  "lib/payout-service.ts": ["transfers.create"],
  "lib/request-refund.ts": ["refunds.create"],
  "lib/scheduler.ts": ["transfers.create"],
  "routes/civic-funding.ts": ["paymentIntents.cancel", "paymentIntents.create"],
  "routes/griot.ts": ["paymentIntents.create"],
  "routes/pool.ts": ["paymentIntents.create"],
  "routes/stripe.ts": [
    "accountLinks.create",
    "accounts.create",
    "paymentIntents.cancel",
    "paymentIntents.create",
  ],
  "workers/cashout-worker.ts": ["transfers.create"],
};

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith("//") && !t.startsWith("*");
    })
    .join("\n");
}

function scan(dir: string, base: string): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      Object.assign(found, scan(full, base));
      continue;
    }
    if (!entry.name.endsWith(".ts")) continue;
    const code = stripComments(readFileSync(full, "utf8"));
    const writes = WRITE_PATTERNS.filter((pattern) => pattern.regex.test(code)).map((pattern) => pattern.name);
    if (writes.length > 0) {
      found[relative(base, full)] = [...writes].sort();
    }
  }
  return found;
}

describe("Stripe-write inventory — every write is inside the money gate", () => {
  const srcRoot = fileURLToPath(new URL("..", import.meta.url));

  it("the source scan matches the documented inventory exactly", () => {
    const expected = Object.fromEntries(
      Object.entries(INVENTORY).map(([file, writes]) => [file, [...writes].sort()]),
    );
    expect(scan(srcRoot, srcRoot)).toEqual(expected);
  });

  it("each gated file carries its gate mechanism", () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    // Service-gated files reference the gate directly.
    for (const rel of [
      "../lib/payout-service.ts",
      "../lib/request-refund.ts",
      "../lib/cancellation-settlement.ts",
      "../lib/scheduler.ts",
      "../workers/cashout-worker.ts",
    ]) {
      expect(read(rel)).toContain("isMoneyMovementEnabled");
    }
    // Route-gated files are covered by the perimeter patterns.
    const gate = read("../middlewares/money-gate.ts");
    expect(gate).toContain("/griot\\/hubs");
    expect(gate).toContain("receipts");
    expect(gate).toContain("/pool\\/(contribute|donate)");
    expect(gate).toContain("civic\\/funding\\/budgets");
    expect(gate).toContain("connect\\/onboard");
  });
});
