import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireApproved } from "../middlewares/auth";
import { requireAdmin } from "../middlewares/authz";
import { isActiveApprovedAdmin } from "../lib/admin-standing";
import { db, businessesTable, businessMembersTable, usersTable, requestsTable, systemSettingsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import { adminLimiter, generalApiLimiter } from "../middlewares/rate-limit";
import { sendPushToUser } from "./push";
import { toPublicBusiness, toBusinessMemberView } from "../lib/business-public";
import { blockedAuthorExclusion, blockedUserIdsAgainst, filterOutBlockedRows, isBlockedBetween } from "../lib/user-blocks";

const router = Router();

const BusinessApplicationBody = z.object({
  legal_name: z.string().trim().min(1).max(200),
  display_name: z.string().trim().min(1).max(200),
  address: z.string().trim().max(500).optional(),
  phone: z.string().trim().max(50).optional(),
});

// Owner update uses the same bounds as the application, all fields optional.
const BusinessUpdateBody = BusinessApplicationBody.partial();

const BusinessInviteBody = z.object({
  email: z.string().trim().email().max(254),
  role: z.enum(["owner", "staff"]).optional(),
});

// ── Helper: verify caller is an active owner of the business ─────────────────
async function requireBusinessOwner(
  businessId: number,
  userId: number,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const [membership] = await db
    .select({ role: businessMembersTable.role, status: businessMembersTable.status })
    .from(businessMembersTable)
    .where(
      and(
        eq(businessMembersTable.business_id, businessId),
        eq(businessMembersTable.user_id, userId),
      ),
    )
    .limit(1);
  if (!membership || membership.status !== "active") {
    return { ok: false, status: 403, error: "You are not a member of this business." };
  }
  if (membership.role !== "owner") {
    return { ok: false, status: 403, error: "Only the business owner can perform this action." };
  }
  return { ok: true };
}

// ── Helper: verify caller is an active member (any role) ─────────────────────
async function requireBusinessMember(
  businessId: number,
  userId: number,
): Promise<{ ok: true; role: string } | { ok: false; status: number; error: string }> {
  const [membership] = await db
    .select({ role: businessMembersTable.role, status: businessMembersTable.status })
    .from(businessMembersTable)
    .where(
      and(
        eq(businessMembersTable.business_id, businessId),
        eq(businessMembersTable.user_id, userId),
      ),
    )
    .limit(1);
  if (!membership || membership.status !== "active") {
    return { ok: false, status: 403, error: "You are not an active member of this business." };
  }
  return { ok: true, role: membership.role };
}

// Account standing: submitting a business application (POST /businesses) and
// polling its status (GET /businesses/mine) stay open to pending accounts, like
// /users/me. Every route that exercises membership/owner powers — reading
// member emails, inviting/removing members, setting spending caps, approving
// staff requests live to helpers — requires an approved account, so a
// pending/denied owner or staff member cannot act through an approved
// business while their own account is unapproved.

// ── POST /businesses — create a business application (starts pending) ─────────
// The creating user is automatically made the owner. Business goes live only
// after an admin approves it (approval_status: pending → approved).
// This reuses the existing admin approval queue pattern from users.approval_status.
router.post("/businesses", requireAuth, generalApiLimiter, async (req, res) => {
  const userId = req.authenticatedUserId!;

  // Open to pending accounts (above), but a denied account must not keep
  // submitting applications into the admin queue or flip its account_type
  // to business. requireAuth bars suspended/banned/deletion-pending; denial
  // flips approval_status only, so it needs this explicit check.
  const [applicant] = await db
    .select({ approval_status: usersTable.approval_status })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!applicant) return res.status(401).json({ error: "User not found" });
  if (applicant.approval_status === "denied") {
    return res.status(403).json({ error: "Your account is not approved to submit a business application." });
  }

  // Feature flag check — honour the global businesses_enabled killswitch.
  const [setting] = await db
    .select({ value: systemSettingsTable.value })
    .from(systemSettingsTable)
    .where(eq(systemSettingsTable.key, "businesses_enabled"))
    .limit(1);
  if (!setting || setting.value !== "true") {
    return res.status(503).json({ error: "Business accounts are not available at this time." });
  }

  // Type-checked, length-bounded fields: this application endpoint stays
  // open to pending accounts, so unbounded/non-string values must not reach
  // the admin review queue (or crash on .trim()).
  const parsed = BusinessApplicationBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "legal_name and display_name are required and fields must be within length limits." });
  }
  const { legal_name, display_name, address, phone } = parsed.data;

  // One pending application per account: this endpoint stays open to
  // pending accounts, so without this a single unapproved account could
  // flood the admin review queue with duplicate pending businesses (and
  // concurrent submissions could race a plain check-then-insert). The
  // per-user advisory lock serializes submissions inside the transaction;
  // a rejected application can be resubmitted.
  const business = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(727505, ${userId})`);
    const [existingPending] = await tx
      .select({ id: businessesTable.id })
      .from(businessesTable)
      .where(
        and(
          eq(businessesTable.created_by_user_id, userId),
          eq(businessesTable.approval_status, "pending"),
        ),
      )
      .limit(1);
    if (existingPending) return null;

    const [created] = await tx
      .insert(businessesTable)
      .values({
        legal_name,
        display_name,
        address: address || null,
        phone: phone || null,
        approval_status: "pending",
        created_by_user_id: userId,
      })
      .returning();

    // Creator becomes the owner automatically
    await tx.insert(businessMembersTable).values({
      business_id: created.id,
      user_id: userId,
      role: "owner",
      status: "active",
      accepted_at: new Date(),
    });

    // Flip account_type on the user now that they've applied
    await tx
      .update(usersTable)
      .set({ account_type: "business" })
      .where(eq(usersTable.id, userId));

    return created;
  });

  if (!business) {
    return res.status(409).json({ error: "You already have a business application awaiting review." });
  }

  logger.info({ business_id: business.id, owner_id: userId }, "Business application submitted");
  return res.status(201).json(toPublicBusiness(business));
});

// ── GET /businesses/mine — list businesses the caller belongs to ───────────────
router.get("/businesses/mine", requireAuth, generalApiLimiter, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const rows = await db
    .select({
      business: businessesTable,
      role: businessMembersTable.role,
      status: businessMembersTable.status,
    })
    .from(businessMembersTable)
    .innerJoin(businessesTable, eq(businessesTable.id, businessMembersTable.business_id))
    .where(
      and(
        eq(businessMembersTable.user_id, userId),
        eq(businessMembersTable.status, "active"),
      ),
    );

  return res.json(
    rows.map(r => ({ ...toPublicBusiness(r.business), member_role: r.role, member_status: r.status })),
  );
});

// ── GET /businesses/:id — get a single business (members only OR admin) ───────
// Admins always bypass the membership guard (needed for admin approval UI).
router.get("/businesses/:id", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  if (isNaN(businessId)) return res.status(400).json({ error: "Invalid id" });

  const [business] = await db
    .select()
    .from(businessesTable)
    .where(eq(businessesTable.id, businessId))
    .limit(1);
  if (!business) return res.status(404).json({ error: "Business not found." });

  // Check if caller is an admin — admins can view any business without membership.
  const [caller] = await db
    .select({ is_admin: usersTable.is_admin, approval_status: usersTable.approval_status, is_suspended: usersTable.is_suspended, trust_score: usersTable.trust_score, deletion_status: usersTable.deletion_status })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);

  if (!isActiveApprovedAdmin(caller)) {
    const guard = await requireBusinessMember(businessId, userId);
    if (!guard.ok) return res.status(guard.status).json({ error: guard.error });
    return res.json(toPublicBusiness(business));
  }

  return res.json(business);
});

// ── PATCH /businesses/:id — update business details (owner only) ──────────────
router.patch("/businesses/:id", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  if (isNaN(businessId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessOwner(businessId, userId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  // Same type/length bounds as the application: unchecked casts let
  // non-strings crash on .trim() and stored arbitrarily large fields.
  const parsed = BusinessUpdateBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Fields must be strings within length limits." });
  }
  const { legal_name, display_name, address, phone } = parsed.data;
  const updates: Record<string, string | Date> = { updated_at: new Date() };
  if (legal_name) updates.legal_name = legal_name;
  if (display_name) updates.display_name = display_name;
  if (address !== undefined) updates.address = address;
  if (phone !== undefined) updates.phone = phone;

  const [updated] = await db
    .update(businessesTable)
    .set(updates)
    .where(eq(businessesTable.id, businessId))
    .returning();

  return res.json(toPublicBusiness(updated));
});

// ── GET /businesses/:id/members — list all members (members only) ─────────────
router.get("/businesses/:id/members", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  if (isNaN(businessId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessMember(businessId, userId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  const members = await db
    .select({
      id: businessMembersTable.id,
      user_id: businessMembersTable.user_id,
      role: businessMembersTable.role,
      status: businessMembersTable.status,
      invited_at: businessMembersTable.invited_at,
      accepted_at: businessMembersTable.accepted_at,
      spending_cap_cents: businessMembersTable.spending_cap_cents,
      name: usersTable.name,
      email: usersTable.email,
      avatar_url: usersTable.avatar_url,
    })
    .from(businessMembersTable)
    .innerJoin(usersTable, eq(usersTable.id, businessMembersTable.user_id))
    // A member in a blocked pair with the caller stays hidden: the list
    // carries name/avatar (and email + spending cap for owners), so showing
    // a blocked counterpart would defeat the block. Own row always stays.
    .where(and(
      eq(businessMembersTable.business_id, businessId),
      blockedAuthorExclusion(userId, businessMembersTable.user_id),
    ));

  return res.json(
    members.map(m => toBusinessMemberView(m, { userId, role: guard.role })),
  );
});

// ── POST /businesses/:id/members — invite a user by email (owner only) ────────
// Creates a pending business_members row. The invitee accepts on next login.
// Requires the business to be approved first — no inviting staff to a pending entity.
router.post("/businesses/:id/members", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  if (isNaN(businessId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessOwner(businessId, userId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  // Ensure the business is approved before staff can be invited.
  // Owners of a pending business cannot recruit staff until an admin approves.
  const [business] = await db
    .select({ approval_status: businessesTable.approval_status })
    .from(businessesTable)
    .where(eq(businessesTable.id, businessId))
    .limit(1);
  if (!business) return res.status(404).json({ error: "Business not found." });
  if (business.approval_status !== "approved") {
    return res.status(403).json({ error: "Business must be approved before inviting members." });
  }

  const parsed = BusinessInviteBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "A valid email is required." });
  const { email, role } = parsed.data;

  const memberRole = role === "owner" ? "owner" : "staff";

  const [invitee] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.email, email.toLowerCase()))
    .limit(1);
  if (!invitee) return res.status(404).json({ error: "No user found with that email." });
  if (invitee.id === userId) return res.status(400).json({ error: "You are already a member." });
  // A blocked pair cannot be recruited into the business: the pending row
  // would surface the invitee's name/email/avatar in the owner's member
  // list. Same generic 404 as an unknown email, so no block is revealed.
  if (await isBlockedBetween(userId, invitee.id)) {
    return res.status(404).json({ error: "No user found with that email." });
  }

  // Upsert — re-activates previously removed members instead of silently no-op'ing.
  // onConflictDoNothing would prevent re-inviting a user whose membership was revoked.
  const [member] = await db
    .insert(businessMembersTable)
    .values({
      business_id: businessId,
      user_id: invitee.id,
      role: memberRole,
      status: "pending",
      invited_at: new Date(),
    })
    .onConflictDoUpdate({
      target: [businessMembersTable.business_id, businessMembersTable.user_id],
      set: { role: memberRole, status: "pending", invited_at: new Date(), accepted_at: null },
    })
    .returning();

  logger.info(
    { business_id: businessId, invitee_id: invitee.id, role: memberRole, invited_by: userId },
    "Business member invited",
  );
  return res.status(201).json(member);
});

// ── DELETE /businesses/:id/members/:userId — remove a member (owner only) ─────
router.delete("/businesses/:id/members/:memberId", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const callerId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  const targetUserId = parseInt(req.params.memberId as string, 10);
  if (isNaN(businessId) || isNaN(targetUserId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessOwner(businessId, callerId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });
  if (targetUserId === callerId) {
    return res.status(400).json({ error: "Owner cannot remove themselves. Transfer ownership first." });
  }

  await db
    .update(businessMembersTable)
    .set({ status: "removed" })
    .where(
      and(
        eq(businessMembersTable.business_id, businessId),
        eq(businessMembersTable.user_id, targetUserId),
      ),
    );

  logger.info({ business_id: businessId, removed_user_id: targetUserId, by: callerId }, "Business member removed");
  return res.json({ ok: true });
});

// ── POST /businesses/:id/members/:memberId/accept — accept an invite ──────────
router.post("/businesses/:id/members/:memberId/accept", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const userId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  const targetUserId = parseInt(req.params.memberId as string, 10);
  if (isNaN(businessId) || isNaN(targetUserId)) return res.status(400).json({ error: "Invalid id" });
  if (userId !== targetUserId) return res.status(403).json({ error: "You can only accept your own invite." });

  // A block created after the invite was sent bars acceptance too: joining
  // would put the accepter under a blocked owner's member list and powers.
  // Same generic 404 as no pending invite, so no block is revealed.
  const owners = await db
    .select({ user_id: businessMembersTable.user_id })
    .from(businessMembersTable)
    .where(and(
      eq(businessMembersTable.business_id, businessId),
      eq(businessMembersTable.role, "owner"),
      eq(businessMembersTable.status, "active"),
    ));
  const blockedOwners = await blockedUserIdsAgainst(
    owners.map((o) => o.user_id),
    [userId],
  );
  if (blockedOwners.size > 0) {
    return res.status(404).json({ error: "No pending invite found." });
  }

  const [updated] = await db
    .update(businessMembersTable)
    .set({ status: "active", accepted_at: new Date() })
    .where(
      and(
        eq(businessMembersTable.business_id, businessId),
        eq(businessMembersTable.user_id, userId),
        eq(businessMembersTable.status, "pending"),
      ),
    )
    .returning();

  if (!updated) return res.status(404).json({ error: "No pending invite found." });

  await db.update(usersTable).set({ account_type: "business" }).where(eq(usersTable.id, userId));
  logger.info({ business_id: businessId, user_id: userId }, "Business invite accepted");
  return res.json(updated);
});

/**
 * Business request rows expose the requester's id, name, title, and amount.
 * A blocked pair must not see each other's rows on the business dashboard
 * or the owner approval queue — claim/discovery already bar blocked pairs,
 * so leaving these lists unfiltered would defeat the block. The caller's
 * own rows stay (blockedUserIdsAgainst never returns the counterpart).
 * The lookup throws on failure, so callers fail closed with no rows.
 */
async function visibleBusinessRequestRows<T extends { requester_id: number }>(
  rows: T[],
  callerId: number,
): Promise<T[]> {
  const blockedIds = await blockedUserIdsAgainst(
    rows.map((row) => row.requester_id),
    [callerId],
  );
  return filterOutBlockedRows(rows, (row) => row.requester_id, blockedIds);
}

// ── GET /businesses/:id/requests — owner dashboard of all business requests ─────
router.get("/businesses/:id/requests", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const callerId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  if (isNaN(businessId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessMember(businessId, callerId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  const rows = await db
    .select({
      id: requestsTable.id,
      title: requestsTable.title,
      status: requestsTable.status,
      payment_type: requestsTable.payment_type,
      pay_it_forward_amount: requestsTable.pay_it_forward_amount,
      requester_id: requestsTable.requester_id,
      requester_name: usersTable.name,
      created_at: requestsTable.created_at,
    })
    .from(requestsTable)
    .leftJoin(usersTable, eq(requestsTable.requester_id, usersTable.id))
    .where(eq(requestsTable.business_id, businessId))
    .orderBy(requestsTable.created_at);

  return res.json(await visibleBusinessRequestRows(rows, callerId));
});

// ── GET /businesses/:id/pending-requests — staff posts awaiting owner approval ──
router.get("/businesses/:id/pending-requests", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const callerId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  if (isNaN(businessId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessOwner(businessId, callerId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  const rows = await db
    .select({
      id: requestsTable.id,
      title: requestsTable.title,
      status: requestsTable.status,
      payment_type: requestsTable.payment_type,
      pay_it_forward_amount: requestsTable.pay_it_forward_amount,
      requester_id: requestsTable.requester_id,
      requester_name: usersTable.name,
      created_at: requestsTable.created_at,
    })
    .from(requestsTable)
    .leftJoin(usersTable, eq(requestsTable.requester_id, usersTable.id))
    .where(
      and(
        eq(requestsTable.business_id, businessId),
        eq(requestsTable.status, "pending_owner_approval"),
      ),
    )
    .orderBy(requestsTable.created_at);

  return res.json(await visibleBusinessRequestRows(rows, callerId));
});

// ── PATCH /businesses/:id/requests/:requestId/approve — owner approve/reject ─────
router.patch("/businesses/:id/requests/:requestId/approve", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const callerId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  const requestId = parseInt(req.params.requestId as string, 10);
  if (isNaN(businessId) || isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessOwner(businessId, callerId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  const { action } = req.body as { action?: "approve" | "reject" };
  if (action !== "approve" && action !== "reject") {
    return res.status(400).json({ error: "action must be 'approve' or 'reject'." });
  }

  const [request] = await db
    .select({
      id: requestsTable.id,
      requester_id: requestsTable.requester_id,
      title: requestsTable.title,
      payment_type: requestsTable.payment_type,
      pay_it_forward_amount: requestsTable.pay_it_forward_amount,
      urgency: requestsTable.urgency,
    })
    .from(requestsTable)
    .where(
      and(
        eq(requestsTable.id, requestId),
        eq(requestsTable.business_id, businessId),
        eq(requestsTable.status, "pending_owner_approval"),
      ),
    )
    .limit(1);

  if (!request) return res.status(404).json({ error: "Pending request not found." });

  // A block in either direction bars owner action on the request: approving
  // would push the request title to a blocked requester and open their post
  // to helpers, and acting on it at all confirms the post exists. Same
  // generic 404 as no pending request, so no block is revealed. The check
  // throws on lookup failure, failing closed before any update or push.
  if (await isBlockedBetween(callerId, request.requester_id)) {
    return res.status(404).json({ error: "Pending request not found." });
  }

  if (action === "reject") {
    await db
      .update(requestsTable)
      .set({ status: "cancelled", cancelled_at: new Date() })
      .where(eq(requestsTable.id, requestId));
    logger.info({ request_id: requestId, business_id: businessId, owner_id: callerId }, "Business request rejected by owner");
    return res.json({ ok: true, action: "rejected" });
  }

  // Pay Now hold (same rule as request creation): an approved staff
  // immediate-pay request with an amount due goes to pending_payment, not
  // straight to open — otherwise helpers are dispatched on a job nobody
  // has paid for and the payout gate blocks their pay at completion.
  // Emergency urgency is exempt so life-safety help is never delayed.
  // The requester completes checkout from the request page; the Stripe
  // webhook flips pending_payment -> open once payment confirms.
  const needsPayment =
    request.payment_type === "immediate" &&
    (request.pay_it_forward_amount ?? 0) > 0 &&
    request.urgency !== "emergency";
  const nextStatus = needsPayment ? "pending_payment" : "open";
  await db
    .update(requestsTable)
    // updated_at marks when payment became due, so the abandoned-checkout
    // expiry counts 72h from approval, not from the staff post (which may
    // have waited days in the owner queue).
    .set({ status: nextStatus, updated_at: new Date() })
    .where(eq(requestsTable.id, requestId));
  logger.info({ request_id: requestId, business_id: businessId, owner_id: callerId, status: nextStatus }, "Business request approved by owner");
  sendPushToUser(request.requester_id, {
    title: needsPayment ? "Approved — complete payment" : "Request approved",
    body: needsPayment
      ? `The owner approved "${request.title}". Complete payment from the request page to send it to helpers.`
      : `The owner approved "${request.title}" and it is now live for helpers.`,
    notifType: "task_accepted",
    requestId,
  }).catch((err) =>
    logger.warn({ err, request_id: requestId }, "business approval push failed"),
  );
  return res.json({ ok: true, action: "approved", status: nextStatus });
});

// ── PATCH /businesses/:id/members/:memberId/cap — set staff spending cap ──────
router.patch("/businesses/:id/members/:memberId/cap", requireAuth, requireApproved, generalApiLimiter, async (req, res) => {
  const callerId = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  const targetUserId = parseInt(req.params.memberId as string, 10);
  if (isNaN(businessId) || isNaN(targetUserId)) return res.status(400).json({ error: "Invalid id" });

  const guard = await requireBusinessOwner(businessId, callerId);
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });
  if (targetUserId === callerId) {
    return res.status(400).json({ error: "Cannot set a spending cap on the owner." });
  }

  const { spending_cap_cents } = req.body as { spending_cap_cents?: number };
  if (spending_cap_cents === undefined || spending_cap_cents < 0 || !Number.isInteger(spending_cap_cents)) {
    return res.status(400).json({ error: "spending_cap_cents must be a non-negative integer (cents)." });
  }

  const [updated] = await db
    .update(businessMembersTable)
    .set({ spending_cap_cents: spending_cap_cents === 0 ? null : spending_cap_cents, updated_at: new Date() })
    .where(
      and(
        eq(businessMembersTable.business_id, businessId),
        eq(businessMembersTable.user_id, targetUserId),
        eq(businessMembersTable.status, "active"),
      ),
    )
    .returning();

  if (!updated) return res.status(404).json({ error: "Active member not found." });
  logger.info({ business_id: businessId, member_id: targetUserId, cap_cents: spending_cap_cents, owner_id: callerId }, "Business member spending cap set");
  return res.json(updated);
});

// ── Admin: GET /admin/businesses — list all businesses for approval queue ─────
// Uses shared requireAdmin() middleware + adminLimiter per project rule: every admin
// endpoint must include the admin rate limiter after requireAdmin().
router.get("/admin/businesses", requireAuth, requireAdmin(), adminLimiter, async (_req, res) => {
  // Limit 500: admin approval queue; unbounded SELECT degrades as businesses grow.
  // Paginate in the UI if the queue ever exceeds this (unlikely for a community platform).
  const businesses = await db.select().from(businessesTable).orderBy(businessesTable.created_at).limit(500);
  return res.json(businesses);
});

// ── Admin: PATCH /admin/businesses/:id/approve — approve or reject ────────────
// Uses shared requireAdmin() middleware + adminLimiter per project rule: every admin
// endpoint must include the admin rate limiter after requireAdmin().
router.patch("/admin/businesses/:id/approve", requireAuth, requireAdmin(), adminLimiter, async (req, res) => {
  const caller = req.authenticatedUserId!;
  const businessId = parseInt(req.params.id as string, 10);
  if (isNaN(businessId)) return res.status(400).json({ error: "Invalid id" });

  const { approval_status } = req.body as { approval_status?: string };
  if (approval_status !== "approved" && approval_status !== "rejected") {
    return res.status(400).json({ error: "approval_status must be 'approved' or 'rejected'." });
  }

  const [updated] = await db
    .update(businessesTable)
    .set({ approval_status, updated_at: new Date() })
    .where(eq(businessesTable.id, businessId))
    .returning();

  if (!updated) return res.status(404).json({ error: "Business not found." });
  logger.info({ business_id: businessId, approval_status, admin_id: caller }, "Business approval updated");
  return res.json(updated);
});

export default router;
