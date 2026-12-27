import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { requireAuth } from "./auth";
import { isFeatureEnabled, type ServerFeature } from "../lib/launch-flags";

interface DeferredRule {
  feature: ServerFeature;
  paths: RegExp;
  /** Privacy removals a person may still make on their own data. */
  ownerDeletes?: RegExp;
  /** Reads stay open (core surface reads through it); only writes defer. */
  writesOnly?: boolean;
}

// Express routing is case-insensitive, so these must be too.
const RULES: DeferredRule[] = [
  { feature: "REWARDS", paths: /^\/(leaderboard|audio-circles\/community-stats)(\/|$)/i },
  {
    feature: "DIASPORA",
    paths: /^\/(griot|diaspora|admin\/griot)(\/|$)/i,
    ownerDeletes: /^\/diaspora\/dna\/connections\/[^/]+\/?$/i,
  },
  {
    // Community home/media read the hub feed for existing members, so reads
    // stay open while Hubs are deferred; posting, commenting, reacting and
    // media uploads wait. Deleting your own post stays available.
    feature: "DIASPORA",
    paths: /^\/community\/hubs(\/|$)/i,
    ownerDeletes: /^\/community\/hubs\/[^/]+\/posts\/[^/]+\/?$/i,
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

/**
 * Rejects deferred areas before any route runs, so no record or balance is
 * touched. Administrators keep read access for audit. Stripe webhooks are not
 * gated: money already authorized must still be recorded.
 */
export async function launchGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const rule = RULES.find((r) => r.paths.test(req.path) && !isFeatureEnabled(r.feature));
  if (!rule) return next();
  if (req.method === "OPTIONS") return next();
  if (rule.writesOnly && (req.method === "GET" || req.method === "HEAD")) return next();
  if (req.method === "DELETE" && rule.ownerDeletes?.test(req.path)) return next();
  if ((req.method !== "GET" && req.method !== "HEAD") || !req.authenticatedUserId) return deny(res);

  await requireAuth(req, res, () => {
    void db.select({ is_admin: usersTable.is_admin })
      .from(usersTable)
      .where(eq(usersTable.id, req.authenticatedUserId!))
      .limit(1)
      .then(([user]) => (user?.is_admin ? next() : deny(res)))
      .catch(() => deny(res));
  });
}
