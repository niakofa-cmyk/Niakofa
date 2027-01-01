import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * §11 item 2.5 incident-escalation basics: reviewing a report filed
 * against a help request must act on the request itself, the way Griot
 * story, Moment, and Exchange report reviews already act on their
 * targets. Before this, a request report review changed only the report
 * row, so a confirmed unsafe request stayed live and claimable.
 *
 * Escalation uses the existing request moderation states (helper-facing
 * lists serve only moderation_status = 'approved'):
 * - under_review holds a pre-claim request ('held' / report_under_review)
 * - resolved_banned removes a pre-claim request (moderation 'rejected' +
 *   status 'cancelled') and auto-dismisses duplicate open reports
 * - resolved_dismissed / resolved_warned releases the hold once no other
 *   report on the request is still open
 * Claimed/completed requests are never silently held or cancelled.
 */
describe("request report escalation (§11 item 2.5)", () => {
  it("escalates request report reviews onto the reported request", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const review = routes.slice(
      routes.indexOf('router.patch("/reports/:id/review"'),
      routes.indexOf('router.get("/users/:id/reports"'),
    );

    expect(review).toContain("if (updated.reported_request_id) {");
    // Pre-claim guard: claimed/completed work is never touched.
    expect(review).toContain('const preClaim = ["open", "pending_owner_approval", "pending_payment"].includes(target.status)');

    // under_review → hold.
    expect(review).toContain('status === "under_review" && preClaim && target.moderation_status === "approved"');
    expect(review).toContain('moderation_status: "held", moderation_reason: "report_under_review"');

    // resolved_banned → remove + auto-dismiss duplicates.
    expect(review).toContain('status === "resolved_banned" && preClaim');
    expect(review).toContain('moderation_status: "rejected"');
    expect(review).toContain('moderation_reason: "report_upheld_safety_violation"');
    expect(review).toContain('status: "cancelled"');
    expect(review).toContain("Auto-dismissed: request already removed via report #${id}");

    // dismissed/warned → release the report hold only when nothing else is open.
    expect(review).toContain('target.moderation_reason === "report_under_review"');
    expect(review).toContain('moderation_status: "approved", moderation_reason: null');

    // The requester is told what happened to their request.
    expect(review).toContain('title: "Request safety review update"');
    expect(review).toContain("actionUrl: `/request/${requestId}/view`");

    // Escalation runs inside the admin review handler, after the report
    // row itself has been updated.
    expect(review.indexOf("if (updated.reported_request_id) {")).toBeGreaterThan(review.indexOf("const [updated] = await db"));
  });
});
