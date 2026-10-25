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
 * Configure the public playable route here only after verifying that the
 * game itself opens in the target deployment. The information page lives at
 * /kids/wfm/about; the playable route is /kids/wfm.
 */
export const WAR_FOR_MARS_LAUNCH_CONFIG: WarForMarsLaunchConfig = {
  href: "/kids/wfm",
  verifiedPubliclyReachable: false,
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
