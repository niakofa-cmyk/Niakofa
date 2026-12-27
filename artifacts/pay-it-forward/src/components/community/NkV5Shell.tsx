import type { ReactNode } from "react";
import { AlertTriangle, Inbox, Loader2, WifiOff } from "lucide-react";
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

type NkV5StateKind = "loading" | "empty" | "error" | "offline";

const STATE_ICON: Record<NkV5StateKind, typeof Loader2> = {
  loading: Loader2,
  empty: Inbox,
  error: AlertTriangle,
  offline: WifiOff,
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
      <Icon size={24} aria-hidden="true" />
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
