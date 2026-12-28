/**
 * Launch feature flags (DeAndre approved 2026-12-27, ChatGPT coordinated).
 *
 * Deferred areas are hidden from navigation and discovery while the launch
 * basics (Community, Moments, People, Exchange/help, notifications, profile)
 * are certified. Deferral is not deletion: routes, records, balances, and
 * history are preserved, and flipping a flag back to true restores the nav
 * entry. Direct links to deferred routes land on DeferredFeaturePage.
 * Server-side rejection of deferred writes is a separate follow-up step.
 */
export const LAUNCH_FEATURES = {
  /** Niakofa Kids + games (incl. War for Mars entry points). */
  kids: false,
  /** Griot Hubs + Diaspora. */
  diaspora: false,
  /** Family Legacy / vault / timeline. */
  familyLegacy: false,
  /** Nia AI assistant entry points. */
  nia: false,
  /** Leaderboards, scores, points, streaks and badges. No rewards pilot. */
  rewards: false,
  /** nk-v5 navigation shell primitives; screens opt in one at a time. */
  nkV5Shell: false,
  /** Media Studio trim editor; deferred at launch (Claude review). */
  mediaTrim: false,
} as const;

export type LaunchFeature = keyof typeof LAUNCH_FEATURES;

export function isLaunchFeatureEnabled(feature: LaunchFeature): boolean {
  return LAUNCH_FEATURES[feature];
}
