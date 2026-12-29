/**
 * Periodic realtime auth revalidation decisions.
 *
 * Socket registration verifies the token once; without re-checking, a
 * socket registered before logout / password change (token_version bump),
 * suspension, denial, account deletion, or token expiry kept receiving
 * targeted realtime events indefinitely. The hub re-runs this decision
 * against fresh user rows and closes sockets that no longer pass.
 * Pending-approval accounts stay connected (they register to hear the
 * approval decision), mirroring requireAuth standing.
 */
export interface SocketAuthRecord {
  userId: number;
  tokenVersion: number;
  /** Token expiry, epoch ms, parsed from the verified token at register. */
  expiresAt: number;
}

export interface RevalidationUserRow {
  id: number;
  approval_status: string | null;
  token_version: number;
  is_suspended: boolean | null;
  trust_score: number | null;
  deletion_status: string | null;
}

export function isSocketAuthStillValid(
  auth: SocketAuthRecord,
  row: RevalidationUserRow | null | undefined,
  now: number,
): boolean {
  if (!row || row.id !== auth.userId) return false;
  if (!Number.isFinite(auth.expiresAt) || now > auth.expiresAt) return false;
  if (auth.tokenVersion !== row.token_version) return false;
  if (row.approval_status === "denied") return false;
  if (row.is_suspended) return false;
  if (row.trust_score !== null && row.trust_score !== undefined && row.trust_score <= -1) return false;
  if (row.deletion_status && row.deletion_status !== "active") return false;
  return true;
}

/** Keys of sockets whose auth no longer passes; missing row fails closed. */
export function socketKeysToClose<K>(
  entries: Iterable<readonly [K, SocketAuthRecord]>,
  rowsById: ReadonlyMap<number, RevalidationUserRow>,
  now: number,
): K[] {
  const close: K[] = [];
  for (const [key, auth] of entries) {
    if (!isSocketAuthStillValid(auth, rowsById.get(auth.userId), now)) close.push(key);
  }
  return close;
}
