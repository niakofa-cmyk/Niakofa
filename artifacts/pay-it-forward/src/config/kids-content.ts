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
 * game itself opens in the target deployment. Never use /kids/wfm here:
 * that route is project information, not gameplay.
 */
export const WAR_FOR_MARS_LAUNCH_CONFIG: WarForMarsLaunchConfig = {
  href: "https://workspacewar-for-mars-production.up.railway.app/",
  verifiedPubliclyReachable: true,
};

export function resolveWarForMarsLaunch(
  config: WarForMarsLaunchConfig = WAR_FOR_MARS_LAUNCH_CONFIG,
): WarForMarsLaunchState {
  const href = config.href?.trim();
  if (!href) return { status: "coming-soon" };
  if (!config.verifiedPubliclyReachable) return { status: "unverified" };

  if (href.startsWith("/") && !href.startsWith("//")) {
    const pathname = href.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
    if (pathname === "/kids/wfm") return { status: "invalid" };
    return { status: "available", href, external: false };
  }

  try {
    const parsed = new URL(href);
    if (
      parsed.protocol !== "https:"
      || !parsed.hostname
      || parsed.username
      || parsed.password
      || (parsed.hostname === "niakofa.com" && (parsed.pathname.replace(/\/+$/, "") || "/") === "/kids/wfm")
    ) {
      return { status: "invalid" };
    }
    return { status: "available", href: parsed.href, external: true };
  } catch {
    return { status: "invalid" };
  }
}
