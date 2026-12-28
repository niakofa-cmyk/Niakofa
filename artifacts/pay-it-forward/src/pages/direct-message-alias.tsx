import { Redirect, useRoute } from "wouter";
import { canonicalizeLegacyDirectMessageUrl } from "@/lib/return-to";

// Stored notifications from before the canonical messages surface link to
// /messages/direct/:id, which is not a frontend route. Redirect those (and
// any bookmarked legacy link) to /messages?mode=direct&conversation=:id.
export function DirectMessageAlias() {
  const [, params] = useRoute("/messages/direct/:conversationId");
  const target = canonicalizeLegacyDirectMessageUrl(`/messages/direct/${params?.conversationId ?? ""}`);
  return <Redirect to={target ?? "/messages"} replace />;
}
