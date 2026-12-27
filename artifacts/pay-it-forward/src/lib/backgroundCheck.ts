import { authHeaders } from "./auth";

/**
 * Start (or resume) the signed-in helper's background check.
 *
 * The server decides the mode: live Checkr returns an invitation URL the
 * helper must open to consent; manual mode records the request as pending
 * for admin review. Already-passed/pending helpers get their status back
 * instead of a duplicate check.
 */
export interface BackgroundCheckStartResult {
  /** Resulting status when the server reports one (passed/pending). */
  status?: string;
  /** Hosted Checkr consent page, live mode only. */
  invitationUrl?: string;
  message: string;
}

export async function startBackgroundCheck(): Promise<BackgroundCheckStartResult> {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  const res = await fetch(`${base}/api/background-checks/initiate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({}),
  });
  const data = (await res.json().catch(() => ({}))) as {
    status?: string;
    mode?: string;
    invitation_url?: string;
    message?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error ?? "Could not start background check. Please try again later.");
  }
  return {
    // Live initiation and manual requests both leave the check pending.
    status: data.status ?? "pending",
    invitationUrl: data.invitation_url,
    message: data.message ?? "Your background check has been started.",
  };
}
