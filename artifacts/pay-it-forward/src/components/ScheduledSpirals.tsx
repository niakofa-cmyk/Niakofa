import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, BellRing, CalendarClock, Video } from "lucide-react";
import { authHeaders } from "@/lib/auth";
import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";
import { toast } from "@/hooks/use-toast";

// ── Upcoming scheduled Spirals (§11 item 2.10 slice iii: discovery) ────────
// The discovery surface for scheduled sessions: every upcoming session from
// GET /audio-circles/scheduled-sessions, chronological, rendered in the
// viewer's local time, with an RSVP ("notify me") toggle per session. RSVP
// is a notification signup only — its count is never rendered, and it has no
// effect on standing. The client type deliberately omits the count field.
export interface UpcomingScheduledSession {
  id: number;
  circle_id: number;
  host_id: number | null;
  host_name: string;
  circle_name: string | null;
  title: string;
  description: string | null;
  topic: string | null;
  video_enabled: boolean;
  scheduled_start_at: string;
  status: string;
  series_id: string | null;
  series_index: number | null;
  viewer_rsvp: boolean;
  is_host: boolean;
}

export function formatUpcomingWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

interface UpcomingSpiralsSectionProps {
  /** When given, only sessions in these spaces are shown (the Following view). */
  circleIds?: number[] | null;
  heading?: string;
}

export function UpcomingSpiralsSection({ circleIds = null, heading = "Upcoming Spirals" }: UpcomingSpiralsSectionProps) {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  const [sessions, setSessions] = useState<UpcomingScheduledSession[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [togglingId, setTogglingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${base}/api/audio-circles/scheduled-sessions`, { headers: authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      const all = (data.scheduled_sessions ?? []) as UpcomingScheduledSession[];
      // The API returns chronological order; sort again so the section's
      // contract does not depend on the caller's endpoint.
      setSessions([...all].sort((a, b) => a.scheduled_start_at.localeCompare(b.scheduled_start_at)));
    } catch (err) {
      reportClientSideEffectFailure("components.scheduled-spirals.load")(err);
    } finally {
      setLoaded(true);
    }
  }, [base]);

  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => {
    if (!circleIds) return sessions;
    const allowed = new Set(circleIds);
    return sessions.filter((s) => allowed.has(s.circle_id));
  }, [sessions, circleIds]);

  const toggleRsvp = async (session: UpcomingScheduledSession) => {
    const next = !session.viewer_rsvp;
    setTogglingId(session.id);
    // Optimistic toggle; restored if the server refuses.
    setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, viewer_rsvp: next } : s)));
    try {
      const res = await fetch(
        `${base}/api/audio-circle-scheduled-sessions/${session.id}/${next ? "rsvp" : "unrsvp"}`,
        { method: "POST", headers: { ...authHeaders() } },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? String(res.status));
      toast({
        title: next ? "We'll notify you" : "Notifications off",
        description: next
          ? `${session.title} · ${formatUpcomingWhen(session.scheduled_start_at)}`
          : session.title,
      });
    } catch {
      setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, viewer_rsvp: !next } : s)));
      toast({ title: "Couldn't update your notification signup", description: "Try again in a moment.", variant: "destructive" });
    } finally {
      setTogglingId(null);
    }
  };

  if (!loaded || visible.length === 0) return null;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <CalendarClock className="w-3.5 h-3.5 text-primary" />
        <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
          {heading} · {visible.length}
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground/70 leading-relaxed">
        Times are shown in your local time. RSVP is just a notification signup — we'll let you know when the Spiral starts.
      </p>
      <div className="space-y-2">
        {visible.map((session) => (
          <div key={session.id} className="bg-card border border-border rounded-2xl p-4 space-y-2">
            <div className="flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <div className="font-black text-sm truncate">{session.title}</div>
                <div className="text-xs text-muted-foreground">
                  {session.circle_name ?? "Spiral"} · Hosted by {session.host_name}
                </div>
                <div className="text-xs font-bold text-foreground mt-0.5">
                  {formatUpcomingWhen(session.scheduled_start_at)}
                </div>
                {session.series_id && (
                  <div className="mt-1.5">
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                      Weekly series{session.series_index ? ` · session ${session.series_index}` : ""}
                    </span>
                  </div>
                )}
                {session.topic && (
                  <div className="mt-1.5">
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border">
                      {session.topic}
                    </span>
                  </div>
                )}
                {session.description && (
                  <div className="mt-1.5 text-[11px] text-muted-foreground/70 line-clamp-2 leading-relaxed">
                    {session.description}
                  </div>
                )}
              </div>
              {session.video_enabled && (
                <span className="flex items-center gap-1 text-[11px] text-primary shrink-0"><Video className="w-3 h-3" /> Video</span>
              )}
            </div>
            {session.is_host ? (
              <div className="text-xs font-bold text-primary bg-primary/10 border border-primary/20 rounded-xl px-3 py-2 text-center">
                You're hosting this one
              </div>
            ) : (
              <button
                type="button"
                disabled={togglingId === session.id}
                onClick={() => void toggleRsvp(session)}
                aria-pressed={session.viewer_rsvp}
                className={`w-full min-h-11 inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition-colors disabled:opacity-50 ${
                  session.viewer_rsvp
                    ? "border-primary/40 text-primary bg-primary/10"
                    : "border-border text-muted-foreground hover:text-primary hover:border-primary/40"
                }`}
              >
                {session.viewer_rsvp ? <BellRing className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
                {session.viewer_rsvp ? "Notifications on" : "Notify me"}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
