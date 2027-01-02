import { readFileSync } from "node:fs";
import { toNonParticipantRequest } from "../lib/request-nearby-public";
import type { AccountLabels } from "../lib/account-labels";

const requestsRoute = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const helpersRoute = readFileSync(new URL("../routes/helpers.ts", import.meta.url), "utf8");
const nearbyPublicLib = readFileSync(
  new URL("../lib/request-nearby-public.ts", import.meta.url),
  "utf8",
);

const STEWARD_LABELS: AccountLabels = {
  kind: "member",
  roles: [{ role: "steward", scope_community_id: 7 }],
  markers: [],
};
const VENDOR_LABELS: AccountLabels = {
  kind: "business",
  roles: [{ role: "vendor", scope_community_id: null }],
  markers: ["verified"],
};

const ROW = {
  id: 42,
  title: "Groceries",
  description: null,
  category: "groceries",
  urgency: "medium",
  status: "claimed",
  payment_type: "goodwill",
  requester_id: 11,
  helper_id: 22,
  lat: 32.7,
  lng: -97.3,
  neighborhood: null,
  pay_it_forward_amount: null,
  pledge_amount: null,
  created_at: new Date(),
  claimed_at: null,
  completed_at: null,
  cancelled_at: null,
  updated_at: null,
  estimated_hours: null,
  photo_url: null,
};

// Account labels slice C (owner-approved spec 2027-01-02): in-context
// badges. Wherever an account acts in a role — as a request's requester
// or assigned helper, in the online-helpers list, on the helper profile
// read — the surface carries the SAME assembled labels the profiles
// show, from the one lib/account-labels source of truth. The
// nearby serializer stays label-free: no identity data beyond the
// requester name/avatar the feed already carries for approved members.
describe("account labels in context (spec 2027-01-02 slice C)", () => {
  it("emits requester/helper labels through the non-participant allowlist only from extras", () => {
    const out = toNonParticipantRequest(ROW, {
      requester_name: "Rae",
      requester_avatar: null,
      helper_name: "Sam",
      requester_labels: VENDOR_LABELS,
      helper_labels: STEWARD_LABELS,
    });
    expect(out.requester_labels).toEqual(VENDOR_LABELS);
    expect(out.helper_labels).toEqual(STEWARD_LABELS);

    const bare = toNonParticipantRequest(ROW, {
      requester_name: "Rae",
      requester_avatar: null,
      helper_name: "Sam",
    });
    expect("requester_labels" in bare).toBe(false);
    expect("helper_labels" in bare).toBe(false);
  });

  it("keeps the nearby serializer label-free", () => {
    const nearbyFn = nearbyPublicLib.slice(
      nearbyPublicLib.indexOf("export function toPublicNearbyRequest"),
      nearbyPublicLib.indexOf("Allowlist serializer for authenticated"),
    );
    expect(nearbyFn).not.toContain("labels");
  });

  it("serves batched labels on the request list and detail reads", () => {
    expect(requestsRoute).toContain('from "../lib/account-labels"');
    expect(requestsRoute).toContain("getAccountLabelsForUsers(allUserIds)");
    expect(requestsRoute).toContain("requester_labels: labelsByUser.get(r.requester_id) ?? null");
    expect(requestsRoute).toContain("getAccountLabelsForUsers(detailLabelIds)");
    expect(requestsRoute).toContain("requester_labels: detailLabels.get(request.requester_id) ?? null");
    expect(requestsRoute).toContain("helper_labels: request.helper_id ? (detailLabels.get(request.helper_id) ?? null) : null");
  });

  it("serves labels on the online-helpers list and the helper profile read", () => {
    expect(helpersRoute).toContain("getAccountLabelsForUsers(visibleHelpers.map(h => h.id))");
    expect(helpersRoute).toContain("account_labels: labelsByHelper.get(h.id) ?? null");
    expect(helpersRoute).toContain("account_labels: await getAccountLabels(helper.id)");
  });
});
