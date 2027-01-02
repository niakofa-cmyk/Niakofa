-- Steward SOS-first queue, slice 1(b)-i (owner-approved queue order
-- 2027-01-02, SOS queue design rule 2027-01-02 08:23 CT).
--
-- An SOS is a reports row with type = 'sos'. Until now it carried no
-- assignee and no escalation state: it landed in the generic admin
-- report list sorted newest-first, so the oldest unhandled SOS — the
-- one waiting longest — sat at the bottom, and nothing re-alerted
-- anyone when it went unacknowledged.
--
-- assigned_to / assigned_at record the steward (or admin) who claimed
-- the SOS. Claiming is the only manual ordering act: the queue order
-- itself is automatic (SOS class first, oldest unhandled first) and is
-- computed on read in lib/sos-queue.ts, never stored.
--
-- escalated_at is stamped exactly once by the escalation sweep when an
-- unclaimed SOS passes the acknowledgement threshold; the stamp is the
-- durable claim that the re-alert/widening already fired, so restarts
-- and multiple instances cannot re-alert for the same SOS.
ALTER TABLE "reports"
  ADD COLUMN IF NOT EXISTS "assigned_to" integer;
ALTER TABLE "reports"
  ADD COLUMN IF NOT EXISTS "assigned_at" timestamp;
ALTER TABLE "reports"
  ADD COLUMN IF NOT EXISTS "escalated_at" timestamp;

CREATE INDEX IF NOT EXISTS "reports_sos_queue_idx"
  ON "reports" ("type", "status", "created_at");
