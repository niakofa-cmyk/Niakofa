import { createHmac } from "node:crypto";

export type PublicLocationFuzzScope = "helper" | "request";

/**
 * Derive stable, server-private jitter. Public entity IDs must never be the
 * only seed: clients can see those IDs and reverse an unkeyed offset.
 */
export function stableLocationFuzzOffsets(
  scope: PublicLocationFuzzScope,
  entityId: number,
  secret: string | undefined = process.env.SESSION_SECRET,
): { lat: number; lng: number } {
  if (!Number.isSafeInteger(entityId) || entityId <= 0) {
    throw new Error("Location privacy identifier is invalid.");
  }
  if (!secret || secret.length < 32) {
    throw new Error("Location privacy key is unavailable.");
  }

  const digest = createHmac("sha256", secret)
    .update(`niakofa:public-location-fuzz:v1:${scope}:${entityId}`)
    .digest();
  const unit = (offset: number) => digest.readUInt32BE(offset) / 0x1_0000_0000;
  return {
    lat: (unit(0) - 0.5) * 0.002,
    lng: (unit(4) - 0.5) * 0.002,
  };
}
