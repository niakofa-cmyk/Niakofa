/**
 * Help-chain leave notification decision.
 *
 * DELETE /requests/:id/helpers/leave deletes the caller's own membership
 * row. The help_chain_left realtime frame tells the requester and the
 * primary helper that a co-helper actually left — it must fire only when
 * a row was really removed. Previously the route deleted (possibly
 * nothing) and then broadcast unconditionally, so any approved account
 * could spam false "helper left" frames to the participants of arbitrary
 * requests, repeatedly, without ever joining their chains.
 */
export function helpChainLeaveRemovedMembership(deletedRows: unknown): boolean {
  return Array.isArray(deletedRows) && deletedRows.length > 0;
}
