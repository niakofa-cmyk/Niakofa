export type WarForMarsLaunchConfig = {
  href: string | null;
  verifiedPubliclyReachable: boolean;
};

export type WarForMarsLaunchState =
  | { status: "coming-soon" }
  | { status: "unverified" }
  | { status: "invalid" }
  | { status: "available"; href: string; external: boolean };

/**
 * Public launch availability is separate from certification of a future game
 * build. The existing production landing and sign-in routes are reachable.
 * This flag does not certify rewards, multiplayer, or age suitability.
 */
export const WAR_FOR_MARS_LAUNCH_CONFIG: WarForMarsLaunchConfig = {
  href: "/kids/wfm",
  verifiedPubliclyReachable: true,
};

export function resolveWarForMarsLaunch(
  config: WarForMarsLaunchConfig = WAR_FOR_MARS_LAUNCH_CONFIG,
): WarForMarsLaunchState {
  const href = config.href?.trim();
  if (!href) return { status: "coming-soon" };
  if (!config.verifiedPubliclyReachable) return { status: "unverified" };

  if (href.startsWith("/") && !href.startsWith("//")) {
    return { status: "available", href, external: false };
  }

  try {
    const parsed = new URL(href);
    if (
      parsed.protocol !== "https:"
      || !parsed.hostname
      || parsed.username
      || parsed.password
    ) {
      return { status: "invalid" };
    }
    return { status: "available", href: parsed.href, external: true };
  } catch {
    return { status: "invalid" };
  }
}
