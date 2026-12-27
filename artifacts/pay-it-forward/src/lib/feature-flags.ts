/**
 * Launch feature flags (DeAndre approved 2026-12-27, ChatGPT coordinated).
 *
 * Deferred areas are hidden from navigation and discovery while the launch
 * basics (Community, Moments, People, Exchange/help, notifications, profile)
 * are certified. Deferral is not deletion: routes, records, balances, and
 * history are preserved, and flipping a flag back to true restores the nav
 * entry. Server-side rejection of deferred writes and deferred direct-link
 * pages are separate follow-up steps — a flag here only controls whether
 * the UI offers the destination.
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
} as const;

export type LaunchFeature = keyof typeof LAUNCH_FEATURES;

export function isLaunchFeatureEnabled(feature: LaunchFeature): boolean {
  return LAUNCH_FEATURES[feature];
}
