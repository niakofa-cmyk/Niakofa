/** URL-driven overlay helpers. IDs are opaque: they never grant access;
 * the server authorizes every detail fetch. */
export function parseOpaqueId(raw: string | null): number | null {
  if (!raw || !/^[1-9]\d{0,15}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}
export function withOverlayParam(search: string, key: string, id: number): string {
  const p = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  p.set(key, String(id));
  const q = p.toString();
  return q ? `?${q}` : "";
}
/** Remove only this overlay layer, preserving every other param. */
export function withoutOverlayParam(search: string, key: string): string {
  const p = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  p.delete(key);
  const q = p.toString();
  return q ? `?${q}` : "";
}
