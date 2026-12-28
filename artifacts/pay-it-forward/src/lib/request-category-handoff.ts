export function resolveRequestCategory(
  handoffCategory: string | null,
  draftCategory: unknown,
): string {
  return handoffCategory ?? String(draftCategory ?? "other");
}

export function resolveRequestUrgency(
  handoffUrgency: string | null,
  category: string,
): "low" | "medium" | "high" | "emergency" {
  if (category === "emergency") return "emergency";
  return handoffUrgency === "low" || handoffUrgency === "high" || handoffUrgency === "emergency"
    ? handoffUrgency
    : "medium";
}
