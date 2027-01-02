import { Redirect, useRoute, useSearch } from "wouter";
import {
  CIRCLE_ROUTE_ALIASES,
  legacySpiralDiscoveryRedirect,
  legacySpiralRoomRedirect,
} from "@/lib/spirals";

// §11 item (2.9)(iii): the legacy Circle URLs (/audio-circles and
// /audio-circle/:id) redirect to the canonical Spiral URLs instead of
// rendering the Spirals pages in place under the old address. The
// aliases stay registered through launch for old bookmarks and external
// links; they sunset only after a post-launch traffic check shows no
// hits. Query strings are preserved so deep-link context survives.
export function SpiralsDiscoveryAlias() {
  const search = useSearch();
  return <Redirect to={legacySpiralDiscoveryRedirect(search)} replace />;
}

export function SpiralRoomAlias() {
  const [, params] = useRoute(CIRCLE_ROUTE_ALIASES.room);
  const search = useSearch();
  const target = params?.id
    ? legacySpiralRoomRedirect(params.id, search)
    : legacySpiralDiscoveryRedirect(search);
  return <Redirect to={target} replace />;
}
