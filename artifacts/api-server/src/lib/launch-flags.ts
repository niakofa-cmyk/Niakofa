import { getHubLeadershipTrustBonus } from "@workspace/trust-tiers";

/**
 * Server-side launch flags (DeAndre approved 2026-12-27). Every deferred area
 * is off unless FEATURE_<NAME>=true. Turning a flag off never deletes data.
 */
export type ServerFeature =
  | "DIASPORA"
  | "KIDS"
  | "KIDS_GAMES"
  | "FAMILY_LEGACY"
  | "FAMILY_LEGACY_UPLOADS"
  | "NIA_GENERAL"
  | "NIA_CORE_ASSIST"
  | "MONEY_MOVEMENT"
  | "REWARDS";

export function isFeatureEnabled(feature: ServerFeature): boolean {
  return process.env[`FEATURE_${feature}`] === "true";
}

/**
 * §11 item 2.65 money gate: money movement is OFF unless the owner has
 * explicitly set FEATURE_MONEY_MOVEMENT=true. Routes enforce it through
 * middlewares/money-gate; money workers check it directly.
 */
export function isMoneyMovementEnabled(): boolean {
  return isFeatureEnabled("MONEY_MOVEMENT");
}

/** Hub leadership earns no trust while Griot Hubs are deferred. */
export function activeHubLeadershipBonus(approvedAt: Date | null, approved: boolean): number {
  return isFeatureEnabled("DIASPORA") ? getHubLeadershipTrustBonus(approvedAt, approved) : 0;
}
