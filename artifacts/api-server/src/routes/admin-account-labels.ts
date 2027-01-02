/**
 * Admin-only account-label management (account-labels spec, slice B).
 *
 * Slice A (#205) built the label read model; this is the panel surface
 * that changes the facts behind it, per the spec's Surfaces section:
 * "label management lives in the existing /admin panel — grant/revoke
 * steward, record verifications, view role history. (Configure area for
 * thresholds, e.g., the anchor amount.)"
 *
 *   GET   /admin/users/:id/labels        — assembled labels + the full
 *         role-grant history (revoked rows included) + verification
 *         records for one account (read-only).
 *   POST  /admin/users/:id/roles         — grant steward (pool-scoped)
 *         or vendor. helper/sponsor are refused: they are earned, never
 *         granted. Idempotent — an identical active grant returns as-is.
 *   POST  /admin/users/:id/roles/:grantId/revoke — revoke a grant; the
 *         row is kept with revoked_at/revoked_by (history never deleted).
 *   PUT   /admin/users/:id/verification  — record a verification state
 *         (unverified/pending/verified) for a subject ("account" at
 *         pilot); only "verified" stamps verified_by/verified_at.
 *   GET   /admin/anchor-settings         — the configured Anchor Sponsor
 *         threshold (cents) and its built-in default.
 *   PATCH /admin/anchor-settings         — set the threshold (Configure
 *         area). Anchor status stays computed from settled, receipt-
 *         verified underwriting on every read — this only moves the bar.
 *
 * Labels are money-blind: nothing here touches standing, priority,
 * coverage, or any money path, so this is not a money-gate surface.
 */
import { Router } from "express";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { adminLimiter } from "../middlewares/rate-limit";
import { logger } from "../lib/logger";
import { setSystemSettings } from "../lib/db-helpers";
import {
  AccountLabelAdminError,
  getAccountLabelDetail,
  grantAccountRole,
  revokeAccountRole,
  setAccountVerification,
  validateRoleGrantInput,
  validateVerificationInput,
} from "../lib/account-label-admin";
import {
  ANCHOR_THRESHOLD_SETTING_KEY,
  getAnchorThresholdCents,
  validateAnchorThresholdInput,
} from "../lib/anchor-threshold";
import { ANCHOR_THRESHOLD_CENTS } from "../lib/sponsor-anchor";

const router = Router();

function parseUserId(raw: string | string[]): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function adminUserId(req: { authenticatedUserId?: number }): number | null {
  return req.authenticatedUserId ?? null;
}

function sendError(res: { status: (code: number) => { json: (body: unknown) => unknown } }, error: unknown, fallback: string) {
  if (error instanceof AccountLabelAdminError) {
    return res.status(error.status).json({ error: error.message });
  }
  logger.error({ error }, fallback);
  return res.status(500).json({ error: fallback });
}

router.get(
  "/admin/users/:id/labels",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const userId = parseUserId(req.params.id);
    if (userId === null) {
      return res.status(400).json({ error: "Account id must be a positive integer." });
    }
    try {
      const detail = await getAccountLabelDetail(userId);
      return res.json(detail);
    } catch (error) {
      return sendError(res, error, "Could not load account labels.");
    }
  },
);

router.post(
  "/admin/users/:id/roles",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const userId = parseUserId(req.params.id);
    if (userId === null) {
      return res.status(400).json({ error: "Account id must be a positive integer." });
    }
    const validation = validateRoleGrantInput(req.body);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }
    try {
      const result = await grantAccountRole(userId, validation.value, adminUserId(req));
      logger.info(
        { adminUserId: adminUserId(req), userId, ...validation.value, status: result.status },
        "Account role grant recorded by admin",
      );
      return res.json({ status: result.status, grant: result.grant });
    } catch (error) {
      return sendError(res, error, "Could not grant the role.");
    }
  },
);

router.post(
  "/admin/users/:id/roles/:grantId/revoke",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const userId = parseUserId(req.params.id);
    const grantId = parseUserId(req.params.grantId);
    if (userId === null || grantId === null) {
      return res.status(400).json({ error: "Account id and grant id must be positive integers." });
    }
    try {
      const result = await revokeAccountRole(userId, grantId, adminUserId(req));
      logger.info(
        { adminUserId: adminUserId(req), userId, grantId, status: result.status },
        "Account role revocation recorded by admin",
      );
      return res.json({ status: result.status, grant: result.grant });
    } catch (error) {
      return sendError(res, error, "Could not revoke the role.");
    }
  },
);

router.put(
  "/admin/users/:id/verification",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const userId = parseUserId(req.params.id);
    if (userId === null) {
      return res.status(400).json({ error: "Account id must be a positive integer." });
    }
    const validation = validateVerificationInput(req.body);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }
    try {
      const record = await setAccountVerification(userId, validation.value, adminUserId(req));
      logger.info(
        { adminUserId: adminUserId(req), userId, ...validation.value },
        "Account verification recorded by admin",
      );
      return res.json({ verification: record });
    } catch (error) {
      return sendError(res, error, "Could not record the verification.");
    }
  },
);

router.get(
  "/admin/anchor-settings",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (_req, res) => {
    try {
      return res.json({
        anchor_threshold_cents: await getAnchorThresholdCents(),
        default_anchor_threshold_cents: ANCHOR_THRESHOLD_CENTS,
      });
    } catch (error) {
      logger.error({ error }, "Anchor settings read failed");
      return res.status(500).json({ error: "Could not load anchor settings." });
    }
  },
);

router.patch(
  "/admin/anchor-settings",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const validation = validateAnchorThresholdInput(req.body);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }
    try {
      await setSystemSettings({
        [ANCHOR_THRESHOLD_SETTING_KEY]: String(validation.thresholdCents),
      });
      logger.info(
        { adminUserId: adminUserId(req), anchorThresholdCents: validation.thresholdCents },
        "Anchor Sponsor threshold updated by admin",
      );
      return res.json({ ok: true, anchor_threshold_cents: validation.thresholdCents });
    } catch (error) {
      logger.error({ error }, "Anchor settings update failed");
      return res.status(500).json({ error: "Could not update anchor settings." });
    }
  },
);

export default router;
