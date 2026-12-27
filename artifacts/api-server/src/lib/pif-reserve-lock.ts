import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/** Distinct from the pool ledger (727502) and hub pledge (727503) lock keys. */
const PIF_RESERVE_LOCK_KEY = 727504;

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Queue within this process first, so at most one pooled connection per replica
// waits on the database lock while the reserve reads use other connections.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Serializes "is the pool reserve enough?" with the insert that commits it, so
 * two Pay It Forward dispatches cannot both spend the same balance. Insert with
 * the supplied transaction; the lock is released when it commits.
 */
export function withPifReserveLock<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
  const run = queue.then(() =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${PIF_RESERVE_LOCK_KEY})`);
      return fn(tx);
    }),
  );
  queue = run.catch(() => undefined);
  return run;
}
