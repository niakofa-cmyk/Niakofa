export function resolveRequestCategory(
  handoffCategory: string | null,
  draftCategory: unknown,
): string {
  return handoffCategory ?? String(draftCategory ?? "other");
}
