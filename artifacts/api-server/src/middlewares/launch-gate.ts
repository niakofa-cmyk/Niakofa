import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { requireAuth } from "./auth";
import { isFeatureEnabled, type ServerFeature } from "../lib/launch-flags";
import { isActiveApprovedAdmin } from "../lib/admin-standing";

interface DeferredRule {
  feature: ServerFeature;
  paths: RegExp;
  /** Privacy removals a person may still make on their own data. */
  ownerDeletes?: RegExp;
  /** Reads stay open (core surface reads through it); only writes defer. */
  writesOnly?: boolean;
}

interface LaunchGateDependencies {
  authenticate: typeof requireAuth;
  isAdmin: (userId: number) => Promise<boolean>;
}

// Express routing is case-insensitive, so these must be too.
const RULES: DeferredRule[] = [
  // /audio-circles/community-stats left this rule in §11 item (2.9)(vi):
  // its rewards machinery (trust score, reputation, achievements) is
  // retired, so the endpoint now serves factual activity counts only.
  { feature: "REWARDS", paths: /^\/(leaderboard)(\/|$)/i },
  {
    feature: "DIASPORA",
    paths: /^\/(griot|diaspora|admin\/griot|admin\/accounts\/[^/]+\/diaspora-home-hub)(\/|$)/i,
    ownerDeletes: /^\/diaspora\/dna\/connections\/[^/]+\/?$/i,
  },
  {
    // Community home/media read the hub feed for existing members, so reads
    // stay open while Hubs are deferred; shared feed writes wait.
    feature: "DIASPORA",
    paths: /^\/community\/hubs(\/|$)/i,
    writesOnly: true,
  },
  { feature: "FAMILY_LEGACY", paths: /^\/family(\/|$)/i },
  { feature: "FAMILY_LEGACY_UPLOADS", paths: /^\/family\/.*(assets|import-gedcom|spark-copy|keep-moment)/i },
  { feature: "NIA_CORE_ASSIST", paths: /^\/nia\/analyze-image\/?$/i },
  {
    feature: "NIA_GENERAL",
    paths: /^\/nia(?!\/analyze-image\/?$)(\/|$)/i,
    ownerDeletes: /^\/nia\/memory\/?$/i,
  },
];

function deny(res: Response): void {
  res.status(403).json({ error: "This part of Niakofa is coming later.", error_code: "FEATURE_DEFERRED" });
}

async function lookupIsAdmin(userId: number): Promise<boolean> {
  const [user] = await db
    .select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  return isActiveApprovedAdmin(user);
}

/**
 * Rejects deferred areas before any route runs, so no record or balance is
 * touched. Administrators keep read access for audit. Stripe webhooks are not
 * gated: money already authorized must still be recorded.
 */
export function createLaunchGate(dependencies: Partial<LaunchGateDependencies> = {}) {
  const authenticate = dependencies.authenticate ?? requireAuth;
  const isAdmin = dependencies.isAdmin ?? lookupIsAdmin;

  return async function launchGate(req: Request, res: Response, next: NextFunction): Promise<void> {
    const rule = RULES.find((r) => r.paths.test(req.path) && !isFeatureEnabled(r.feature));
    if (!rule) return next();
    if (req.method === "OPTIONS") return next();
    if (rule.writesOnly && (req.method === "GET" || req.method === "HEAD")) return next();
    if (req.method === "DELETE" && rule.ownerDeletes?.test(req.path)) return next();
    if ((req.method !== "GET" && req.method !== "HEAD") || !req.authenticatedUserId) return deny(res);

    await authenticate(req, res, () => {
      void isAdmin(req.authenticatedUserId!)
        .then((admin) => (admin ? next() : deny(res)))
        .catch(() => deny(res));
    });
  };
}

export const launchGate = createLaunchGate();
