import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  canAutoCreateCommunityFromLocation,
  isValidCoordinatePair,
} from "../lib/community-pool";

/**
 * Privacy/pool red-team follow-up: a fresh location auto-created a
 * Community Pool row for ANY verified US county — and every account starts
 * "pending", while registration and the GPS ping both resolved with
 * create-if-missing. A never-approved account could therefore teleport
 * county to county minting unapproved pool rows (default $10,000 target
 * reserve each) before any admin review, and out-of-range coordinates were
 * accepted into the same resolver. Creation is now gated on approved
 * standing; pending accounts resolve to existing communities only, and
 * impossible coordinates resolve to nothing.
 */
describe("isValidCoordinatePair", () => {
  it("accepts real coordinates including the bounds and 0,0", () => {
    expect(isValidCoordinatePair(32.7555, -97.3308)).toBe(true);
    expect(isValidCoordinatePair(90, 180)).toBe(true);
    expect(isValidCoordinatePair(-90, -180)).toBe(true);
    expect(isValidCoordinatePair(0, 0)).toBe(true);
  });

  it("rejects out-of-range, non-finite, and non-number coordinates", () => {
    expect(isValidCoordinatePair(90.0001, 0)).toBe(false);
    expect(isValidCoordinatePair(-91, 0)).toBe(false);
    expect(isValidCoordinatePair(0, 180.5)).toBe(false);
    expect(isValidCoordinatePair(0, -181)).toBe(false);
    expect(isValidCoordinatePair(Number.NaN, -97.33)).toBe(false);
    expect(isValidCoordinatePair(32.75, Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidCoordinatePair(null, -97.33)).toBe(false);
    expect(isValidCoordinatePair("32.75", -97.33)).toBe(false);
    expect(isValidCoordinatePair(undefined, undefined)).toBe(false);
  });
});

describe("canAutoCreateCommunityFromLocation", () => {
  it("allows an approved, active, unsuspended account", () => {
    expect(canAutoCreateCommunityFromLocation({ approval_status: "approved", is_suspended: false, deletion_status: "active" })).toBe(true);
  });

  it("blocks pending and denied accounts (pre-approval creation)", () => {
    expect(canAutoCreateCommunityFromLocation({ approval_status: "pending", is_suspended: false, deletion_status: "active" })).toBe(false);
    expect(canAutoCreateCommunityFromLocation({ approval_status: "denied", is_suspended: false, deletion_status: "active" })).toBe(false);
    expect(canAutoCreateCommunityFromLocation({ approval_status: null, is_suspended: false, deletion_status: "active" })).toBe(false);
  });

  it("blocks suspended and deleting/deleted approved accounts", () => {
    expect(canAutoCreateCommunityFromLocation({ approval_status: "approved", is_suspended: true, deletion_status: "active" })).toBe(false);
    expect(canAutoCreateCommunityFromLocation({ approval_status: "approved", is_suspended: false, deletion_status: "pending_deletion" })).toBe(false);
    expect(canAutoCreateCommunityFromLocation({ approval_status: "approved", is_suspended: false, deletion_status: null })).toBe(false);
    expect(canAutoCreateCommunityFromLocation(null)).toBe(false);
    expect(canAutoCreateCommunityFromLocation(undefined)).toBe(false);
  });
});

describe("community creation gate wiring", () => {
  it("the resolver validates bounds and forwards createIfMissing (defaulting to create)", async () => {
    const lib = await fs.readFile(new URL("../lib/community-pool.ts", import.meta.url), "utf8");
    const resolver = lib.slice(lib.indexOf("export async function resolveCommunityFromFreshLocation"), lib.indexOf("export type CommunityAssignmentDecision"));
    expect(resolver).toContain("isValidCoordinatePair(lat, lng)");
    expect(resolver).toContain("createIfMissing: options.createIfMissing ?? true");
    const forCoords = lib.slice(lib.indexOf("export async function resolveCommunityIdForCoords"), lib.indexOf("export type ClaimScopeDecision"));
    expect(forCoords).toContain("if (!isValidCoordinatePair(lat, lng)) return null;");
    // Bounds are checked before any geocode/create work.
    expect(forCoords.indexOf("isValidCoordinatePair")).toBeLessThan(forCoords.indexOf("reverseGeocode(lat, lng)"));
  });

  it("registration paths resolve without creating (accounts start pending)", async () => {
    const users = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const register = users.slice(users.indexOf('router.post("/users/register"'), users.indexOf('router.post("/users/request-password-reset"'));
    expect(register).toContain("createIfMissing: false");
    const google = await fs.readFile(new URL("../routes/google-auth.ts", import.meta.url), "utf8");
    expect(google).toContain("createIfMissing: false");
  });

  it("the location ping and community endpoint gate creation on approved standing", async () => {
    const users = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const ping = users.slice(users.indexOf('router.patch("/users/:id/location"'), users.indexOf('router.put("/users/me/community"'));
    expect(ping).toContain("createIfMissing: canAutoCreateCommunityFromLocation(user)");
    const picker = users.slice(users.indexOf('router.put("/users/me/community"'), users.indexOf("// Account deletion is an anonymization workflow"));
    expect(picker).toContain("createIfMissing: canAutoCreateCommunityFromLocation(user)");
    expect(picker).toContain("approval_status: usersTable.approval_status");
  });
});
