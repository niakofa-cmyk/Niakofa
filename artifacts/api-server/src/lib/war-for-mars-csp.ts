// Direct Production Clerk access is isolated to WFM documents. Do not add these
// origins to Niakofa's global policy or accept CSP sources from request input.
// Clerk requirements:
// https://clerk.com/docs/guides/secure/best-practices/csp-headers
const GAME_SOURCES: Record<string, string[]> = {
  "script-src": [
    "https://clerk.niakofa.com",
    "https://challenges.cloudflare.com",
    "https://*.protect.clerk.com",
  ],
  "connect-src": [
    "https://clerk.niakofa.com",
    "https://*.protect.clerk.com:*",
    // The deployed game currently calls its dedicated Railway API directly.
    "https://workspaceapi-server-production-cbfc.up.railway.app",
  ],
  "img-src": ["https://img.clerk.com"],
  "frame-src": [
    "https://challenges.cloudflare.com",
    "https://*.protect.clerk.com",
  ],
};

/** Extend the server-owned baseline; never replace it with an upstream policy. */
export function warForMarsContentSecurityPolicy(baseline: string): string {
  const directives = new Map(
    baseline.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
      const [name, ...values] = part.split(/\s+/);
      return [name, values] as const;
    }),
  );
  for (const [name, sources] of Object.entries(GAME_SOURCES)) {
    const current = directives.get(name) ?? directives.get("default-src") ?? ["'self'"];
    // 'none' cannot be combined with explicit sources.
    directives.set(name, [...new Set([...current.filter((source) => source !== "'none'"), ...sources])]);
  }
  return [...directives].map(([name, sources]) => [name, ...sources].join(" ")).join(";");
}
