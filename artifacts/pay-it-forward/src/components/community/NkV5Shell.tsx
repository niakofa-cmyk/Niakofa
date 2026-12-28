import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Inbox, Loader2, ShieldAlert, WifiOff } from "lucide-react";
import "./nk-v5.css";

/**
 * Niakofa v5 shell primitives (Claude design review 2026-12-27, step 1).
 * Presentational only: props in, no router/API/auth decisions here.
 * Screens opt in by wrapping in <NkV5Shell> one at a time behind their
 * own flag; nothing renders differently until a screen does.
 */
export function NkV5Shell({ children }: { children: ReactNode }) {
  return (
    <div className="nk-v5">
      <div className="nk5-shell-inner">{children}</div>
    </div>
  );
}

export function NkV5Card({ children }: { children: ReactNode }) {
  return <section className="nk5-card">{children}</section>;
}

type NkV5StateKind = "loading" | "empty" | "error" | "offline" | "permission" | "success";

const STATE_ICON: Record<NkV5StateKind, typeof Loader2> = {
  loading: Loader2,
  empty: Inbox,
  error: AlertTriangle,
  offline: WifiOff,
  permission: ShieldAlert,
  success: CheckCircle2,
};

/** Shared loading/empty/error/offline state — the states every Stitch
 *  screen was missing. Retry is a real 44px button when provided. */
export function NkV5State({
  kind,
  title,
  message,
  onRetry,
  retryLabel = "Try again",
}: {
  kind: NkV5StateKind;
  title: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const Icon = STATE_ICON[kind];
  return (
    <div className="nk5-state" role={kind === "error" ? "alert" : "status"}>
      <Icon size={24} aria-hidden="true" className={kind === "loading" ? "nk5-spin" : undefined} />
      <p className="nk5-subheading">{title}</p>
      {message ? <p className="nk5-body nk5-muted">{message}</p> : null}
      {onRetry ? (
        <button type="button" className="nk5-btn nk5-btn--ghost" onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

/** Confirm dialog primitive: presentational, caller owns the action. */
export function NkV5Confirm({
  title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", danger, onConfirm, onCancel,
}: {
  title: string; message?: string; confirmLabel?: string; cancelLabel?: string;
  danger?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <div className="nk-v5" role="alertdialog" aria-label={title}>
      <div className="nk5-state">
        <p className="nk5-subheading">{title}</p>
        {message ? <p className="nk5-body nk5-muted">{message}</p> : null}
        <button type="button" className={`nk5-btn ${danger ? "nk5-btn--danger" : "nk5-btn--act"}`} onClick={onConfirm}>{confirmLabel}</button>
        <button type="button" className="nk5-btn nk5-btn--ghost" onClick={onCancel}>{cancelLabel}</button>
      </div>
    </div>
  );
}

export interface NkV5NavItem { key: string; label: string; href: string; active?: boolean; }

/** Navigation shell primitives (header / mobile tabs / desktop rail).
 *  Presentational only; caller supplies the shared five launch items. */
export function NkV5Header({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="nk5-header"><p className="nk5-subheading">{title}</p>{children}</header>;
}
export function NkV5Tabs({ items }: { items: NkV5NavItem[] }) {
  return (
    <nav className="nk5-tabs" aria-label="Primary">
      {items.map((i) => (
        <a key={i.key} className="nk5-tab" href={i.href} aria-current={i.active ? "page" : undefined}>{i.label}</a>
      ))}
    </nav>
  );
}
export function NkV5Rail({ items }: { items: NkV5NavItem[] }) {
  return (
    <nav className="nk5-rail" aria-label="Primary">
      {items.map((i) => (
        <a key={i.key} className="nk5-tab" href={i.href} aria-current={i.active ? "page" : undefined}>{i.label}</a>
      ))}
    </nav>
  );
}
