import type { Request, Response, NextFunction } from "express";

// The game's API surface on this origin (see lib/war-for-mars-proxy.ts).
const GAME_API = /^\/api\/(__clerk|game|strikes|market|world)(\/|$)/i;

/**
 * Niakofa Kids was extracted to its own product/repo (owner decision
 * 2027-01-02) and the KIDS / KIDS_GAMES launch flags retired with it.
 * Until the War for Mars track decides the proxy's fate on its own
 * merits, the game stays deferred on this origin exactly as it was
 * while the flags were off: game APIs are refused, nothing is forwarded
 * to the game service, and /kids links (now a separate product's old
 * paths) fall through to the app's "Coming later" page, marked noindex.
 */
export function deferredGameGate(req: Request, res: Response, next: NextFunction): void {
  if (/^\/kids(\/|$)/i.test(req.path)) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  if (GAME_API.test(req.path)) {
    res.status(403).json({ error: "This part of Niakofa is coming later.", error_code: "FEATURE_DEFERRED" });
    return;
  }
  next();
}
