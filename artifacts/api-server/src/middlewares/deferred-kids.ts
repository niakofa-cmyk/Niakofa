import type { Request, Response, NextFunction } from "express";
import { isFeatureEnabled } from "../lib/launch-flags";

// The game's API surface on this origin (see lib/war-for-mars-proxy.ts).
const GAME_API = /^\/api\/(__clerk|game|strikes|market|world)(\/|$)/i;

/**
 * Used in place of the War for Mars proxy while Kids games are deferred: game
 * APIs are refused and /kids links fall through to the app's "Coming later"
 * page, marked noindex. Nothing is forwarded to the game service.
 */
export function deferredKidsGate(req: Request, res: Response, next: NextFunction): void {
  if (/^\/kids(\/|$)/i.test(req.path) && !(isFeatureEnabled("KIDS") && isFeatureEnabled("KIDS_GAMES"))) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  if (GAME_API.test(req.path)) {
    res.status(403).json({ error: "This part of Niakofa is coming later.", error_code: "FEATURE_DEFERRED" });
    return;
  }
  next();
}
