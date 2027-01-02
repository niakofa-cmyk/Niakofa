/**
 * Sponsor Routes (government / business / faith / individual)
 *
 * Endpoints for entities to apply as named community pool sponsors
 * (entity_type, migration 0217). Follows the same approval-queue pattern
 * as businesses.ts.
 *
 * POST   /gov-sponsors                    — submit an application (authenticated user)
 * GET    /gov-sponsors/mine               — list my own applications
 * NOTE: there is deliberately NO admin endpoint that books sponsor money
 * into the pool. Sponsor funds enter ONLY through the verified civic-funding
 * rail (budgets + Stripe receipts in routes/civic-funding.ts), where a
 * receipt settles via signed webhook before it counts as usable. The former
 * POST /gov-sponsors/:id/fund and /subsidize-pledge endpoints credited
 * spendable pool money from a typed-in amount with no payment, receipt, or
 * external reference, and were retired 2026-12-31 (sponsor money integrity).
 * Sponsor list reads (mine + admin) also carry the COMPUTED anchor status
 * (item 11d, lib/sponsor-anchor.ts): anchor only while settled,
 * receipt-verified funds are at or above the $250 threshold.
 * GET    /admin/gov-sponsors              — list all (admin only)
 * PATCH  /admin/gov-sponsors/:id/approve  — approve or reject (admin only)
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { db, governmentSponsorsTable, governmentSponsorMembersTable, governmentBudgetReceiptsTable, usersTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import {
  computeSponsorAnchorStatuses,
  type SponsorAnchorStatus,
  type SponsorReceiptForAnchor,
} from "../lib/sponsor-anchor";
import { getAnchorThresholdCents } from "../lib/anchor-threshold";

/**
 * Anchor status (item 11d) for a batch of sponsors: computed on read from
 * each sponsor's settled, receipt-verified budget receipts — never stored,
 * so refunds/disputes revoke it automatically. Sponsors with no receipts
 * resolve to a zero settled total.
 */
async function anchorStatusesForSponsors(
  sponsors: readonly { id: number; approval_status: string }[],
): Promise<Map<number, SponsorAnchorStatus>> {
  if (sponsors.length === 0) return new Map();
  const receiptRows = await db
    .select({
      government_sponsor_id: governmentBudgetReceiptsTable.government_sponsor_id,
      status: governmentBudgetReceiptsTable.status,
      settlement_status: governmentBudgetReceiptsTable.settlement_status,
      net_amount_cents: governmentBudgetReceiptsTable.net_amount_cents,
      amount_refunded_cents: governmentBudgetReceiptsTable.amount_refunded_cents,
      net_refunded_cents: governmentBudgetReceiptsTable.net_refunded_cents,
      refund_net_verified: governmentBudgetReceiptsTable.refund_net_verified,
      net_disputed_cents: governmentBudgetReceiptsTable.net_disputed_cents,
      dispute_net_verified: governmentBudgetReceiptsTable.dispute_net_verified,
    })
    .from(governmentBudgetReceiptsTable)
    .where(inArray(
      governmentBudgetReceiptsTable.government_sponsor_id,
      sponsors.map((sponsor) => sponsor.id),
    ));
  const bySponsor = new Map<number, SponsorReceiptForAnchor[]>();
  for (const row of receiptRows) {
    const list = bySponsor.get(row.government_sponsor_id) ?? [];
    list.push(row);
    bySponsor.set(row.government_sponsor_id, list);
  }
  return computeSponsorAnchorStatuses(sponsors, bySponsor, await getAnchorThresholdCents());
}

function withAnchor<T extends { id: number; approval_status: string }>(
  row: T,
  anchor: SponsorAnchorStatus | undefined,
): T & {
  anchor_status: string;
  is_anchor: boolean;
  settled_verified_amount: string;
  anchor_threshold_amount: string;
} {
  const settled = anchor?.settled_verified_cents ?? 0;
  const threshold = anchor?.anchor_threshold_cents ?? 0;
  return {
    ...row,
    anchor_status: anchor?.anchor_status ?? "sponsor",
    is_anchor: anchor?.is_anchor ?? false,
    settled_verified_amount: (settled / 100).toFixed(2),
    anchor_threshold_amount: (threshold / 100).toFixed(2),
  };
}
import { adminLimiter, generalApiLimiter } from "../middlewares/rate-limit";

const router = Router();

const GovSponsorApplicationBody = z.object({
  entity_name: z.string().trim().min(1).max(200),
  // Sponsor generalization (item 11c slice 1): sponsors are no longer
  // government-only. Absent = 'government' so existing clients keep working.
  entity_type: z
    .enum(["government", "business", "faith", "individual"])
    .optional()
    .default("government"),
  county: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(50),
  city: z.string().trim().max(100).optional(),
  contact_name: z.string().trim().min(1).max(200),
  contact_email: z.string().trim().email().max(254),
  contact_phone: z.string().trim().max(50).optional(),
  description: z.string().trim().max(2000).optional(),
  website_url: z.string().trim().max(500).optional(),
});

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
    entity_name, entity_type, county, state, city, contact_name,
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
        entity_type,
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
  const anchors = await anchorStatusesForSponsors(rows);
  return res.json(rows.map((row) => withAnchor(row, anchors.get(row.id))));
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
        entity_type: governmentSponsorsTable.entity_type,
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
    const anchors = await anchorStatusesForSponsors(rows);
    return res.json(rows.map((row) => withAnchor(row, anchors.get(row.id))));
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

    // Sponsor members/roles (11c slice 3): on approval the submitter
    // becomes the sponsor's owner member, so the roster has exactly one
    // owner from day one (0219 backfills pre-existing sponsors the same
    // way). Re-approval after rejection reactivates the owner row.
    if (approval_status === "approved") {
      await db
        .insert(governmentSponsorMembersTable)
        .values({
          government_sponsor_id: updated.id,
          user_id: updated.submitted_by_user_id,
          role: "owner",
          status: "active",
          accepted_at: new Date(),
        })
        .onConflictDoUpdate({
          target: [governmentSponsorMembersTable.government_sponsor_id, governmentSponsorMembersTable.user_id],
          set: { role: "owner", status: "active", accepted_at: new Date(), updated_at: new Date() },
        });
    }

    logger.info(
      { gov_sponsor_id: sponsorId, approval_status, reviewer: reviewerId },
      "gov-sponsor: application reviewed",
    );
    return res.json(updated);
  },
);

export default router;
