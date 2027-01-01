/**
 * Pay It Forward Pledge Reconciliation Worker
 *
 * Runs daily via BullMQ repeatable job. INTERNAL BOOKKEEPING ONLY.
 *
 * Scans all completed Pay It Forward requests where pledge_paid <
 * pledge_amount and pledge_status = 'active' (skips forgiven/written_off —
 * those are closed by admin decision) and keeps the matching
 * payment_transactions row's state in sync with what was actually paid:
 *   - "partially_repaid" if some was paid back
 *   - "pending_contribution" if nothing paid yet (awaiting Pay It Forward)
 *
 * Pay It Forward payment state transitions:
 *   PLEDGED (pending_contribution) → PARTIAL (partially_repaid) → CLOSED (completed)
 *   Or: PLEDGED → SPONSORED (community pool covers it)
 *   Or: PLEDGED → FORGIVEN/WRITTEN_OFF (pledge_status set by admin)
 *
 * ── Reminder + enforcement steps RETIRED (§11 item 3) ──────────────────
 * Under the adopted free mutual-aid model, Pay It Forward carries NO
 * repayment obligation: paying it forward is done in kind, when the
 * neighbor is able. This worker formerly sent push + email reminders
 * chasing repayment for overdue scheduled payments (citing the old
 * two-year lifecycle and its trust-score rules) and logged old unpaid
 * pledges for admin follow-up. All of that is
 * removed: unpaid pledges are never reminded, nudged, defaulted, or
 * penalized, and standing is money-blind. The scheduler-side scheduled
 * payment reminder worker is retired in the same slice. This worker now
 * only reconciles recorded payment state; it contacts no one.
 * Voluntary contributions into the cost fund remain welcome and are never
 * tracked as debts. Historical pledge rows keep their recorded status —
 * clearing test pledges stays an owner-gated production data step.
 */
import { Worker, type Job } from "bullmq";
import { db, requestsTable, paymentTransactionsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { getRedisConnection, QUEUE } from "../lib/queue";
import { logger } from "../lib/logger";
import { trackWorker } from "../lib/worker-lifecycle";

const PLEDGE_JOB_NAME = "daily-pledge-reconciliation";
// Repeat every 24 hours
const PLEDGE_REPEAT_OPTS = { pattern: "0 9 * * *" }; // 9 AM daily

async function reconcilePledges(_job: Job): Promise<void> {
  const now = new Date();
  logger.info({ at: now.toISOString() }, "pledge-worker: starting reconciliation");

  // 1. Find all active Pay It Forward requests that are completed but not
  //    fully paid back. Exclude forgiven / written_off pledges — those are
  //    closed by admin decision and their recorded state is final.
  const unpaidPledges = await db
    .select()
    .from(requestsTable)
    .where(
      and(
        eq(requestsTable.payment_type, "pay_it_forward"),
        eq(requestsTable.status, "completed"),
        eq(requestsTable.pledge_status, "active"),
        // pledge_paid < pledge_amount (still outstanding on paper)
        sql`COALESCE(${requestsTable.pledge_paid}, 0) < COALESCE(${requestsTable.pledge_amount}, 0)`
      )
    );

  logger.info({ count: unpaidPledges.length }, "pledge-worker: outstanding Pay It Forward pledges");

  for (const request of unpaidPledges) {
    const pledgePaid = request.pledge_paid ?? 0;

    // 2. Update payment_transactions state to match what was recorded as
    //    paid. This is bookkeeping only — it sends no reminder, applies no
    //    penalty, and changes no standing.
    const newState = pledgePaid > 0 ? "partially_repaid" : "pending_contribution";
    await db
      .update(paymentTransactionsTable)
      .set({ state: newState, updated_at: now })
      .where(
        and(
          eq(paymentTransactionsTable.request_id, request.id),
          eq(paymentTransactionsTable.payment_type, "pay_it_forward")
        )
      );
  }

  // ── Auto-default + reminder steps removed ─────────────────────────────
  // Auto-default logic (pledges outstanding past a grace window) and the
  // push/email reminders chasing repayment are RETIRED under the free mutual-aid
  // model (§11 item 3): Pay It Forward carries no repayment obligation, so
  // pledges are never marked defaulted, never penalized, and never nudged.
  // Do not reintroduce defaulting, reminders, or trust/goodwill penalties
  // for unpaid pledges anywhere.

  logger.info("pledge-worker: reconciliation complete");
}

export async function startPledgeWorker(): Promise<Worker | null> {
  const conn = getRedisConnection();
  if (!conn) {
    logger.warn("pledge-worker: Redis not configured — worker will not start");
    return null;
  }

  // Schedule the daily job (idempotent — BullMQ deduplicates repeatable jobs by name)
  const { pledgeQueue } = await import("../lib/queue");
  if (pledgeQueue) {
    await pledgeQueue.add(PLEDGE_JOB_NAME, {}, {
      repeat: PLEDGE_REPEAT_OPTS,
      jobId: PLEDGE_JOB_NAME,   // stable ID prevents duplicate scheduling on restart
    });
    logger.info("pledge-worker: daily reconciliation scheduled (9 AM)");
  }

  const worker = new Worker(QUEUE.PLEDGE_RECONCILIATION, reconcilePledges, {
    connection: conn,
    concurrency: 1,  // single-threaded — DB writes must serialize
  });

  worker.on("completed", (job) =>
    logger.info({ jobId: job.id }, "pledge-worker: reconciliation complete")
  );
  worker.on("failed", (job, err) =>
    logger.error({ jobId: job?.id, err }, "pledge-worker: reconciliation failed")
  );

  logger.info("pledge-worker: started");
  trackWorker(worker);
  return worker;
}
