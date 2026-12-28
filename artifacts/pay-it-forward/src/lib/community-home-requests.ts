export const HOME_REQUEST_CARD_LIMIT = 3;

export type HomeRequestCategoryFilter =
  | "all"
  | "groceries"
  | "transportation"
  | "errands"
  | "home_repair"
  | "emergency";

export function filterHomeRequests<T extends { category: string }>(
  requests: readonly T[],
  category: HomeRequestCategoryFilter,
): T[] {
  const matching = category === "all"
    ? requests
    : requests.filter((request) => request.category === category);

  return matching.slice(0, HOME_REQUEST_CARD_LIMIT);
}
