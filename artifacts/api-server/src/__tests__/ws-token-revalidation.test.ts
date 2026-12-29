import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  isSocketAuthStillValid,
  socketKeysToClose,
  type RevalidationUserRow,
  type SocketAuthRecord,
} from "../lib/ws-token-revalidation";

// Registration verified the token once, so a socket opened before logout /
// password change / suspension / denial / deletion / expiry kept realtime
// indefinitely. These runtime cases pin the revalidation decision the hub
// now runs periodically; the wiring assertions pin that the hub actually
// records auth at register, revalidates on a timer, and that revocation
// routes close sockets immediately.
describe("realtime token revalidation", () => {
  const now = 1_800_000_000_000;
  const auth: SocketAuthRecord = { userId: 7, tokenVersion: 3, expiresAt: now + 60_000 };
  const row: RevalidationUserRow = {
    id: 7,
    approval_status: "approved",
    token_version: 3,
    is_suspended: false,
    trust_score: 50,
    deletion_status: "active",
  };

  it("keeps valid approved and pending sockets", () => {
    expect(isSocketAuthStillValid(auth, row, now)).toBe(true);
    expect(isSocketAuthStillValid(auth, { ...row, approval_status: "pending" }, now)).toBe(true);
    expect(isSocketAuthStillValid(auth, { ...row, trust_score: null, deletion_status: null }, now)).toBe(true);
  });

  it("closes revoked, expired, denied, suspended, banned, deleting, missing", () => {
    expect(isSocketAuthStillValid(auth, { ...row, token_version: 4 }, now)).toBe(false); // logout/password
    expect(isSocketAuthStillValid(auth, row, now + 60_001)).toBe(false); // expiry
    expect(isSocketAuthStillValid({ ...auth, expiresAt: Number.NaN }, row, now)).toBe(false);
    expect(isSocketAuthStillValid(auth, { ...row, approval_status: "denied" }, now)).toBe(false);
    expect(isSocketAuthStillValid(auth, { ...row, is_suspended: true }, now)).toBe(false);
    expect(isSocketAuthStillValid(auth, { ...row, trust_score: -1 }, now)).toBe(false);
    expect(isSocketAuthStillValid(auth, { ...row, deletion_status: "pending_purge" }, now)).toBe(false);
    expect(isSocketAuthStillValid(auth, undefined, now)).toBe(false);
    expect(isSocketAuthStillValid(auth, { ...row, id: 8 }, now)).toBe(false);
  });

  it("selects only the stale sockets from a mixed registry", () => {
    const entries = new Map<string, SocketAuthRecord>([
      ["valid", auth],
      ["revoked", { userId: 8, tokenVersion: 1, expiresAt: now + 60_000 }],
      ["gone", { userId: 9, tokenVersion: 1, expiresAt: now + 60_000 }],
    ]);
    const rows = new Map<number, RevalidationUserRow>([
      [7, row],
      [8, { ...row, id: 8, token_version: 2 }],
    ]);
    expect(socketKeysToClose(entries, rows, now)).toEqual(["revoked", "gone"]);
  });

  it("hub records auth, revalidates periodically, revocation routes disconnect", async () => {
    const hub = await fs.readFile(new URL("../lib/ws-hub.ts", import.meta.url), "utf8");
    expect(hub).toContain("socketAuth.set(socket,");
    expect(hub).toContain("revalidateSocketAuth()");
    expect(hub).toContain("export function disconnectUserSockets");
    expect(hub).toContain("socketKeysToClose(socketAuth, rowsById, Date.now())");
    const users = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    expect(users.match(/disconnectUserSockets\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    const reports = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    expect(reports).toContain("disconnectUserSockets(listing.seller_id");
    const admin = await fs.readFile(new URL("../routes/admin-analytics.ts", import.meta.url), "utf8");
    expect(admin).toContain("disconnectUserSockets(userId");
  });
});
