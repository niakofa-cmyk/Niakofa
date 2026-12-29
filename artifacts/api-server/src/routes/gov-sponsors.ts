/**
 * Government / County Sponsor Routes
 *
 * Endpoints for county and government entities to apply as named community pool
 * sponsors. Follows the same approval-queue pattern as businesses.ts.
 *
 * POST   /gov-sponsors                    — submit an application (authenticated user)
 * GET    /gov-sponsors/mine               — list my own applications
 * POST   /gov-sponsors/:id/fund           — fund the pool from an approved sponsor (admin)
 * POST   /gov-sponsors/:id/subsidize-pledge — county pays down a defaulted pledge (admin)
 * GET    /admin/gov-sponsors              — list all (admin only)
 * PATCH  /admin/gov-sponsors/:id/approve  — approve or reject (admin only)
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { db, communityPoolLedgerTable, governmentSponsorsTable, usersTable, requestsTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import { adminLimiter, generalApiLimiter } from "../middlewares/rate-limit";
import { recordPoolContribution, processPendingMinimums, getPoolBalance } from "../lib/community-pool";
import { broadcast } from "../lib/ws-hub";
import { isExactCentAmount, resolvePledgeSubsidy } from "../lib/money-amounts";

const router = Router();

const GovSponsorApplicationBody = z.object({
  entity_name: z.string().trim().min(1).max(200),
  county: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(50),
  city: z.string().trim().max(100).optional(),
  contact_name: z.string().trim().min(1).max(200),
  contact_email: z.string().trim().email().max(254),
  contact_phone: z.string().trim().max(50).optional(),
  description: z.string().trim().max(2000).optional(),
  website_url: z.string().trim().max(500).optional(),
});

async function findCommunityId(county: string, state: string): Promise<number | null> {
  const result = await db.execute<{ id: number }>(sql`
    SELECT id
    FROM communities
    WHERE LOWER(TRIM(county)) = LOWER(TRIM(${county}))
      AND LOWER(TRIM(state)) = LOWER(TRIM(${state}))
    ORDER BY id ASC
    LIMIT 1
  `);
  return result.rows[0]?.id ?? null;
}

// ── POST /gov-sponsors — submit a government/county sponsor application ─────────
router.post("/gov-sponsors", requireAuth, generalApiLimiter, async (req, res) => {
  const submittedBy = req.authenticatedUserId!;

  // Open to pending accounts, but a denied account must not keep submitting
  // sponsor applications into the admin queue. requireAuth bars
  // suspended/banned/deletion-pending; denial flips approval_status only,
  // so it needs this explicit check (same as POST /businesses).
  const [applicant] = await db
    .select({ approval_status: usersTable.approval_status })
    .from(usersTable)
    .where(eq(usersTable.id, submittedBy))
    .limit(1);
  if (!applicant) return res.status(401).json({ error: "User not found" });
  if (applicant.approval_status === "denied") {
    return res.status(403).json({ error: "Your account is not approved to submit a sponsor application." });
  }

  // Type-checked, length-bounded fields: this application endpoint stays
  // open to pending accounts, so unbounded/non-string values must not reach
  // the admin review queue (or crash on .trim()).
  const parsed = GovSponsorApplicationBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "entity_name, county, state, contact_name and a valid contact_email are required and fields must be within length limits." });
  }
  const {
    entity_name, county, state, city, contact_name,
    contact_email, contact_phone, description, website_url,
  } = parsed.data;

  // One pending application per account, same admin-queue flooding guard
  // as POST /businesses: serialize per submitter with an advisory lock so
  // concurrent submissions cannot race the check. Rejected applications
  // can be resubmitted.
  const created = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(727506, ${submittedBy})`);
    const [existingPending] = await tx
      .select({ id: governmentSponsorsTable.id })
      .from(governmentSponsorsTable)
      .where(
        and(
          eq(governmentSponsorsTable.submitted_by_user_id, submittedBy),
          eq(governmentSponsorsTable.approval_status, "pending"),
        ),
      )
      .limit(1);
    if (existingPending) return null;

    const [row] = await tx
      .insert(governmentSponsorsTable)
      .values({
        entity_name,
        county,
        state: state.toUpperCase(),
        city: city || null,
        contact_name,
        contact_email: contact_email.toLowerCase(),
        contact_phone: contact_phone || null,
        description: description || null,
        website_url: website_url || null,
        submitted_by_user_id: submittedBy,
      })
      .returning();
    return row;
  });

  if (!created) {
    return res.status(409).json({ error: "You already have a sponsor application awaiting review." });
  }

  logger.info(
    { gov_sponsor_id: created.id, entity: created.entity_name, submitted_by: submittedBy },
    "gov-sponsor: application submitted",
  );
  return res.status(201).json(created);
});

// ── GET /gov-sponsors/mine — list caller's own applications ──────────────────
router.get("/gov-sponsors/mine", requireAuth, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const rows = await db
    .select()
    .from(governmentSponsorsTable)
    .where(eq(governmentSponsorsTable.submitted_by_user_id, userId))
    .orderBy(governmentSponsorsTable.created_at);
  return res.json(rows);
});

// ── GET /admin/gov-sponsors — list all applications (admin only) ─────────────
router.get(
  "/admin/gov-sponsors",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (_req, res) => {
    const rows = await db
      .select({
        id: governmentSponsorsTable.id,
        entity_name: governmentSponsorsTable.entity_name,
        county: governmentSponsorsTable.county,
        state: governmentSponsorsTable.state,
        city: governmentSponsorsTable.city,
        contact_name: governmentSponsorsTable.contact_name,
        contact_email: governmentSponsorsTable.contact_email,
        contact_phone: governmentSponsorsTable.contact_phone,
        description: governmentSponsorsTable.description,
        website_url: governmentSponsorsTable.website_url,
        approval_status: governmentSponsorsTable.approval_status,
        admin_notes: governmentSponsorsTable.admin_notes,
        submitted_by_user_id: governmentSponsorsTable.submitted_by_user_id,
        reviewed_at: governmentSponsorsTable.reviewed_at,
        reviewed_by_user_id: governmentSponsorsTable.reviewed_by_user_id,
        created_at: governmentSponsorsTable.created_at,
        submitter_name: usersTable.name,
        submitter_email: usersTable.email,
      })
      .from(governmentSponsorsTable)
      .leftJoin(
        usersTable,
        eq(governmentSponsorsTable.submitted_by_user_id, usersTable.id),
      )
      .orderBy(governmentSponsorsTable.created_at);
    return res.json(rows);
  },
);

// ── POST /gov-sponsors/:id/fund — fund the community pool from an approved sponsor ─
// Admin-only: records an inbound contribution from a government/county sponsor.
// Body: { amount: number, notes?: string }
// The sponsor must be in "approved" state. Amount is in dollars (positive).
// After recording the contribution, backfills any queued helpers who were
// waiting because the pool was empty (processPendingMinimums), then broadcasts
// a real-time pool_updated event so the frontend balance reflects instantly.
router.post(
  "/gov-sponsors/:id/fund",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const sponsorId = parseInt(req.params.id as string, 10);
    if (isNaN(sponsorId)) return res.status(400).json({ error: "Invalid sponsor id" });

    const rawAmount = (req.body as { amount?: unknown }).amount;
    const amount = typeof rawAmount === "number" ? rawAmount : parseFloat(String(rawAmount ?? ""));
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: "amount must be a positive number (dollars)." });
    }
    if (!isExactCentAmount(amount)) {
      return res.status(400).json({ error: "amount must be a whole number of cents." });
    }

    const [sponsor] = await db
      .select({
        id: governmentSponsorsTable.id,
        entity_name: governmentSponsorsTable.entity_name,
        county: governmentSponsorsTable.county,
        state: governmentSponsorsTable.state,
        approval_status: governmentSponsorsTable.approval_status,
      })
      .from(governmentSponsorsTable)
      .where(eq(governmentSponsorsTable.id, sponsorId))
      .limit(1);

    if (!sponsor) return res.status(404).json({ error: "Government sponsor not found." });
    if (sponsor.approval_status !== "approved") {
      return res.status(403).json({
        error: `"${sponsor.entity_name}" is not yet approved. Approve the sponsor before recording a pool contribution.`,
        approval_status: sponsor.approval_status,
      });
    }
    const communityId = await findCommunityId(sponsor.county, sponsor.state);
    if (communityId == null) {
      return res.status(409).json({
        error: `No Community Pool is configured for ${sponsor.county}, ${sponsor.state}. Configure the community before recording sponsor funds.`,
      });
    }

    const customNotes = (req.body as { notes?: string }).notes?.trim();
    const notes = customNotes || `Pool funding from ${sponsor.entity_name} (Gov Sponsor #${sponsorId})`;

    const recorded = await recordPoolContribution({
      amount,
      userId: req.authenticatedUserId!,
      // The authenticated admin records the funding, but is not the
      // government sponsor. Avoid attributing the sponsor's money to the
      // administrator's personal History.
      historyUserId: null,
      notes,
      governmentSponsorId: sponsorId,
      communityId,
    });

    if (!recorded) {
      return res.status(409).json({ error: "Contribution already recorded (duplicate detected)." });
    }

    // Backfill helpers who were waiting because the pool was empty.
    const backfilled = await processPendingMinimums().catch((err: unknown) => {
      logger.error({ err }, "gov-sponsor fund: processPendingMinimums failed (non-fatal)");
      return 0;
    });

    const newBalance = await getPoolBalance();

    broadcast({ type: "pool_updated", payload: { balance: newBalance } });

    logger.info(
      { gov_sponsor_id: sponsorId, entity: sponsor.entity_name, amount, backfilled, new_balance: newBalance },
      "gov-sponsor: pool funding recorded",
    );

    return res.status(201).json({
      gov_sponsor_id: sponsorId,
      entity_name: sponsor.entity_name,
      amount_contributed: amount,
      backfilled_helpers: backfilled,
      new_pool_balance: newBalance,
    });
  },
);

// ── POST /gov-sponsors/:id/subsidize-pledge — county pays down a defaulted pledge ─
// Admin-only: an approved county/gov sponsor forgives a requester's defaulted
// (or active) PIF pledge. This records a pool contribution from the sponsor and
// sets the pledge to 'forgiven' (admin-granted charity). The requester receives
// a partial trust_score restoration (+5) to signal the county stood behind them.
//
// Design note: this is NOT self-service repayment. It is admin-mediated county
// co-signing — the county covers the requester's obligation. Use /fund for
// direct pool contributions not tied to a specific pledge.
router.post(
  "/gov-sponsors/:id/subsidize-pledge",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const sponsorId = parseInt(req.params.id as string, 10);
    if (isNaN(sponsorId)) return res.status(400).json({ error: "Invalid sponsor id" });

    const rawRequestId = (req.body as { request_id?: unknown }).request_id;
    const requestId = typeof rawRequestId === "number" ? rawRequestId : parseInt(String(rawRequestId ?? ""), 10);
    if (isNaN(requestId) || requestId < 1) {
      return res.status(400).json({ error: "request_id (the help request with the outstanding pledge) is required." });
    }

    const rawAmount = (req.body as { amount?: unknown }).amount;
    const customNotes = (req.body as { notes?: string }).notes?.trim();
    if (typeof rawAmount === "number" && rawAmount > 0 && !isExactCentAmount(rawAmount)) {
      return res.status(400).json({ error: "amount must be a whole number of cents." });
    }

    // Validate the sponsor is approved before doing anything
    const [sponsor] = await db
      .select({
        id: governmentSponsorsTable.id,
        entity_name: governmentSponsorsTable.entity_name,
        county: governmentSponsorsTable.county,
        state: governmentSponsorsTable.state,
        approval_status: governmentSponsorsTable.approval_status,
      })
      .from(governmentSponsorsTable)
      .where(eq(governmentSponsorsTable.id, sponsorId))
      .limit(1);

    if (!sponsor) return res.status(404).json({ error: "Government sponsor not found." });
    if (sponsor.approval_status !== "approved") {
      return res.status(403).json({
        error: `"${sponsor.entity_name}" is not yet approved. Approve the sponsor first.`,
        approval_status: sponsor.approval_status,
      });
    }

    // Fetch the request and validate pledge eligibility
    const [helpRequest] = await db
      .select({
        id: requestsTable.id,
        requester_id: requestsTable.requester_id,
        pledge_status: requestsTable.pledge_status,
        pledge_amount: requestsTable.pledge_amount,
        pledge_paid: requestsTable.pledge_paid,
        payment_type: requestsTable.payment_type,
      })
      .from(requestsTable)
      .where(eq(requestsTable.id, requestId))
      .limit(1);

    if (!helpRequest) return res.status(404).json({ error: "Help request not found." });
    const sponsorCommunityId = await findCommunityId(sponsor.county, sponsor.state);
    if (sponsorCommunityId == null) {
      return res.status(409).json({
        error: `No Community Pool is configured for ${sponsor.county}, ${sponsor.state}. Configure the community before subsidizing a pledge.`,
      });
    }
    const requesterCommunity = await db.execute<{ community_id: number | null }>(sql`
      SELECT community_id FROM users WHERE id = ${helpRequest.requester_id} LIMIT 1
    `);
    if (requesterCommunity.rows[0]?.community_id !== sponsorCommunityId) {
      return res.status(409).json({
        error: "The sponsor and request must belong to the same Community Pool.",
      });
    }
    if (helpRequest.payment_type !== "pay_it_forward") {
      return res.status(400).json({ error: "This request does not have a pay-it-forward pledge." });
    }
    if (helpRequest.pledge_status === "repaid") {
      return res.status(409).json({ error: "This pledge was already fully repaid by the requester." });
    }
    if (helpRequest.pledge_status === "forgiven" || helpRequest.pledge_status === "written_off") {
      return res.status(409).json({ error: `Pledge is already resolved (status: ${helpRequest.pledge_status}).` });
    }
    // Allow subsidizing 'active' (early support) or 'defaulted' pledges
    if (helpRequest.pledge_status !== "active" && helpRequest.pledge_status !== "defaulted") {
      return res.status(400).json({ error: `Cannot subsidize a pledge with status '${helpRequest.pledge_status}'.` });
    }

    // Amount defaults to the outstanding balance; an explicit amount must
    // be exact cents and may not exceed what is still owed. A partial
    // subsidy pays the pledge down — only full coverage forgives it.
    const subsidy = resolvePledgeSubsidy(rawAmount, helpRequest.pledge_amount, helpRequest.pledge_paid);
    if (!subsidy) {
      return res.status(400).json({
        error: "amount must be a positive whole-cent amount no greater than the pledge's outstanding balance.",
      });
    }
    const { amount, fullyCovers } = subsidy;
    const notes = customNotes || `County pledge subsidy — ${sponsor.entity_name} (Gov Sponsor #${sponsorId}) co-signed request #${requestId}`;

    // Pledge pay-down/forgiveness, trust restoration, and the pool ledger
    // credit commit together or not at all. Previously the pledge was
    // forgiven first and the contribution recorded afterwards, so a failed
    // or duplicate contribution left a forgiven pledge with no money in
    // the pool. The conditional update re-checks eligibility atomically:
    // a pledge repaid/forgiven/resolved after the fetch above, or paid
    // down below this amount, matches 0 rows and nothing is credited.
    let applied = false;
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(requestsTable)
        .set({
          pledge_paid: sql`COALESCE(${requestsTable.pledge_paid}, 0) + ${amount}`,
          ...(fullyCovers ? { pledge_status: "forgiven" as const } : {}),
        })
        .where(and(
          eq(requestsTable.id, requestId),
          eq(requestsTable.payment_type, "pay_it_forward"),
          sql`${requestsTable.pledge_status} IN ('active', 'defaulted')`,
          sql`COALESCE(${requestsTable.pledge_amount}, 0) - COALESCE(${requestsTable.pledge_paid}, 0) >= ${amount} - 0.001`,
        ))
        .returning({ id: requestsTable.id });
      if (!updated) return;
      applied = true;

      if (fullyCovers) {
        // Partial trust_score restoration — county co-signing shows community support
        await tx
          .update(usersTable)
          .set({ trust_score: sql`LEAST(100, COALESCE(${usersTable.trust_score}, 5) + 5)` })
          .where(eq(usersTable.id, helpRequest.requester_id));
      }

      // Same ledger shape as recordPoolContribution, minus the personal
      // History row: this is the sponsor's money, not the recording
      // admin's contribution (matches /fund's historyUserId: null).
      await tx.insert(communityPoolLedgerTable).values({
        entry_type: "sponsor_contribution",
        amount,
        user_id: req.authenticatedUserId!,
        community_id: sponsorCommunityId,
        notes,
        government_sponsor_id: sponsorId,
      });
    });

    if (!applied) {
      return res.status(409).json({
        error: "This pledge changed while the subsidy was being recorded. Refresh and try again.",
      });
    }

    // Backfill pending helpers now that the contribution has committed.
    await processPendingMinimums().catch((err: unknown) => {
      logger.error({ err }, "gov-sponsor subsidize-pledge: processPendingMinimums failed (non-fatal)");
    });
    const newBalance = await getPoolBalance();
    broadcast({ type: "pool_updated", payload: { balance: newBalance } });

    const pledgeStatus = fullyCovers ? "forgiven" : helpRequest.pledge_status;
    logger.info(
      { gov_sponsor_id: sponsorId, request_id: requestId, requester_id: helpRequest.requester_id, amount, fully_covers: fullyCovers, entity: sponsor.entity_name },
      fullyCovers
        ? "gov-sponsor: county pledge subsidy applied — pledge forgiven, trust_score +5"
        : "gov-sponsor: county pledge subsidy applied — partial pay-down, pledge still outstanding",
    );

    return res.status(200).json({
      gov_sponsor_id: sponsorId,
      entity_name: sponsor.entity_name,
      request_id: requestId,
      requester_id: helpRequest.requester_id,
      amount_subsidized: amount,
      outstanding_remaining: Math.round((subsidy.outstanding - amount) * 100) / 100,
      pledge_status: pledgeStatus,
      trust_score_delta: fullyCovers ? 5 : 0,
    });
  },
);

// ── PATCH /admin/gov-sponsors/:id/approve — approve or reject ────────────────
router.patch(
  "/admin/gov-sponsors/:id/approve",
  requireAuth,
  requireAdmin(),
  adminLimiter,
  async (req, res) => {
    const reviewerId = req.authenticatedUserId!;
    const sponsorId = parseInt(req.params.id as string, 10);
    if (isNaN(sponsorId)) return res.status(400).json({ error: "Invalid id" });

    const { approval_status, admin_notes } = req.body as {
      approval_status?: string;
      admin_notes?: string;
    };

    if (approval_status !== "approved" && approval_status !== "rejected") {
      return res
        .status(400)
        .json({ error: "approval_status must be 'approved' or 'rejected'." });
    }

    const [updated] = await db
      .update(governmentSponsorsTable)
      .set({
        approval_status,
        admin_notes: admin_notes?.trim() ?? null,
        reviewed_at: new Date(),
        reviewed_by_user_id: reviewerId,
        updated_at: new Date(),
      })
      .where(eq(governmentSponsorsTable.id, sponsorId))
      .returning();

    if (!updated) return res.status(404).json({ error: "Application not found." });

    logger.info(
      { gov_sponsor_id: sponsorId, approval_status, reviewer: reviewerId },
      "gov-sponsor: application reviewed",
    );
    return res.json(updated);
  },
);

export default router;
