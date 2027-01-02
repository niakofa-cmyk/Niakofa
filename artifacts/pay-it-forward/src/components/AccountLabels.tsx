import { Award, BadgeCheck, HeartHandshake, Landmark, Shield, Store } from "lucide-react";

/**
 * Account labels (owner-approved spec 2027-01-02), slice A display.
 *
 * The server assembles labels from the facts that prove them
 * (lib/account-labels) and every surface renders them from this one
 * component — labels are structured data, never free text.
 *
 * Display hierarchy (owner-confirmed): identity first, then roles, then
 * honors. The account KIND is always a plain-text line — for
 * organizations exactly as for individuals — and never a badge. Roles
 * and earned markers render as badges. The word "Admin" never appears:
 * staff accounts carry the "Niakofa Team" marker instead.
 */

export interface AccountRoleLabelData {
  role: string;
  scope_community_id: number | null;
}

export interface AccountLabelsData {
  kind: string;
  roles: AccountRoleLabelData[];
  markers: string[];
}

export const ACCOUNT_KIND_LABELS: Record<string, string> = {
  member: "Community member",
  business: "Business",
  charity: "Charity",
  church: "Church",
};

export function accountKindLabel(kind: string | null | undefined): string {
  return ACCOUNT_KIND_LABELS[kind ?? ""] ?? ACCOUNT_KIND_LABELS.member;
}

const ROLE_BADGES: Record<string, { label: string; Icon: typeof HeartHandshake }> = {
  helper: { label: "Helper", Icon: HeartHandshake },
  steward: { label: "Steward", Icon: Landmark },
  sponsor: { label: "Sponsor", Icon: Shield },
  vendor: { label: "Vendor", Icon: Store },
};

const MARKER_BADGES: Record<string, { label: string; Icon: typeof BadgeCheck }> = {
  verified: { label: "Verified", Icon: BadgeCheck },
  anchor_sponsor: { label: "Anchor Sponsor", Icon: Award },
  niakofa_team: { label: "Niakofa Team", Icon: Shield },
};

/** Layer 1: the kind line — plain text on the identity line, never a badge. */
export function AccountKindLine({
  labels,
  className,
}: {
  labels: AccountLabelsData | null | undefined;
  className?: string;
}) {
  if (!labels) return null;
  return (
    <p data-testid="account-kind-line" className={className}>
      {accountKindLabel(labels.kind)}
    </p>
  );
}

/** Layers 2 + 3: role badges, then earned-marker badges. */
export function AccountLabelBadges({
  labels,
  className,
}: {
  labels: AccountLabelsData | null | undefined;
  className?: string;
}) {
  if (!labels) return null;
  const badges: { key: string; label: string; Icon: typeof Shield }[] = [];
  for (const role of labels.roles ?? []) {
    const badge = ROLE_BADGES[role.role];
    if (badge) badges.push({ key: `role-${role.role}-${role.scope_community_id ?? ""}`, ...badge });
  }
  for (const marker of labels.markers ?? []) {
    const badge = MARKER_BADGES[marker];
    if (badge) badges.push({ key: `marker-${marker}`, ...badge });
  }
  if (badges.length === 0) return null;
  return (
    <div data-testid="account-label-badges" className={className}>
      {badges.map(({ key, label, Icon }) => (
        <span
          key={key}
          className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full border bg-primary/10 border-primary/30 text-primary"
        >
          <Icon className="w-3 h-3" />
          {label}
        </span>
      ))}
    </div>
  );
}
