import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useLocation, useSearch } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { Radio, Users, Mic, Video, ArrowLeft, Search, WifiOff, Crown, X, Share2, Bell, BellOff, CalendarClock, CalendarPlus, Pencil, Play } from "lucide-react";
import { useAppContext } from "@/lib/AppContext";
import { authHeaders } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { useCachedList } from "@/hooks/useCachedList";
import { acquireCircleDevice } from "@/lib/circleMediaReadiness";
import { SPIRALS_PATHS } from "@/lib/spirals";
import { SpiralMark } from "@/components/SpiralMark";
import { UpcomingSpiralsSection, downloadSpiralCalendarInvite } from "@/components/ScheduledSpirals";

interface LiveSessionSummary {
  id: number;
  title: string;
  host_id: number;
  host_name: string;
  video_enabled: boolean;
  is_recording: boolean;
  started_at: string;
  speaker_count: number;
  listener_count: number;
  topic?: string | null;
  description?: string | null;
}

interface CircleSummary {
  id: number;
  city_key: string;
  city_display: string;
  neighborhood_id: number | null;
  name: string;
  neighborhood_name: string | null;
  neighborhood_emoji: string | null;
  neighborhood_geometry_status?: "unconfigured" | "pending_review" | "scheduled" | "verified" | "invalid";
  live_session: LiveSessionSummary | null;
  is_following: boolean;
}

interface Recording {
  id: number;
  title: string;
  host_id: number | null;
  host_name: string | null;
  recording_url: string;
  started_at: string;
  ended_at: string | null;
}

interface RecommendedCircle {
  id: number;
  name: string;
  city_display: string;
  neighborhood_name: string | null;
  neighborhood_emoji: string | null;
  live_session: LiveSessionSummary | null;
  is_following: boolean;
  follower_count: number;
  reason: string;
}

interface TrendingCircle {
  id: number;
  name: string;
  city_display: string;
  neighborhood_name: string | null;
  neighborhood_emoji: string | null;
  live_session: LiveSessionSummary | null;
  participant_count: number;
  trend_score: number;
}

interface NearbyCircle {
  id: number;
  name: string;
  city_display: string;
  city_key: string;
  neighborhood_name: string | null;
  neighborhood_emoji: string | null;
  distance_km: number;
  live_session: LiveSessionSummary | null;
}

// ── Scheduled sessions (§11 item 2.10 slice ii: host UI) ────────────────────
// A scheduled session is created from the Host a Spiral flow ("Schedule for
// later") and managed by its host from the discovery page below. Start times
// are stored UTC by the API; the UI collects and renders local time. RSVP is
// a notification signup only — counts are never shown as a score here.
interface ScheduledSession {
  id: number;
  circle_id: number;
  host_id: number | null;
  host_name: string;
  circle_name: string | null;
  title: string;
  description: string | null;
  topic: string | null;
  video_enabled: boolean;
  max_speakers: number;
  recording_allowed: boolean;
  scheduled_start_at: string;
  status: string;
  started_session_id: number | null;
  series_id: string | null;
  series_index: number | null;
  viewer_rsvp: boolean;
  is_host: boolean;
}

// Slice (v) lifecycle windows, mirroring the server constants: a host
// may start from 15 minutes before the scheduled time, and an unstarted
// session expires 60 minutes after it.
const SCHEDULED_START_EARLY_MS = 15 * 60 * 1000;
const SCHEDULED_EXPIRY_GRACE_MS = 60 * 60 * 1000;

function isStartableScheduled(session: ScheduledSession): boolean {
  if (session.status !== "scheduled") return false;
  const startMs = new Date(session.scheduled_start_at).getTime();
  const now = Date.now();
  return now >= startMs - SCHEDULED_START_EARLY_MS && now <= startMs + SCHEDULED_EXPIRY_GRACE_MS;
}

interface SchedulePayload {
  title: string;
  description?: string;
  topic?: string;
  video_enabled: boolean;
  max_speakers: number;
  recording_allowed: boolean;
  scheduled_start_at: string;
  repeat_weekly?: { occurrences: number };
}

function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatScheduledWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const SESSION_KEY = "niakofa_circles_city";

// ── Pre-join host modal ──────────────────────────────────────────────────────
const SPEAKER_LIMIT_OPTIONS = [4, 8, 12, 13, 18, 24] as const;

interface HostModalProps {
  circle: CircleSummary;
  onClose: () => void;
  onStart: (circle: CircleSummary, videoEnabled: boolean, title: string, description: string, topic: string, maxSpeakers: number, recordingAllowed: boolean) => void;
  onSchedule: (circle: CircleSummary, payload: SchedulePayload) => void;
  starting: boolean;
  scheduling: boolean;
  base: string;
}

function HostCircleModal({ circle, onClose, onStart, onSchedule, starting, scheduling }: HostModalProps) {
  const [when, setWhen] = useState<"now" | "later">("now");
  const [repeatWeekly, setRepeatWeekly] = useState(false);
  const [repeatCount, setRepeatCount] = useState(4);
  const [startAtLocal, setStartAtLocal] = useState(() => toLocalInputValue(new Date(Date.now() + 24 * 60 * 60 * 1000)));
  const [format, setFormat] = useState<"audio" | "video">("audio");
  const [title, setTitle] = useState(() =>
    circle.neighborhood_name ? `${circle.neighborhood_name} Spiral` : `${circle.city_display} Spiral`
  );
  const [description, setDescription] = useState("");
  const [topic, setTopic] = useState("");
  const [maxSpeakers, setMaxSpeakers] = useState<number>(12);
  const [recordingAllowed, setRecordingAllowed] = useState(false);
  const [micReady, setMicReady] = useState<boolean | null>(null);
  const [camReady, setCamReady] = useState<boolean | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  // Location-independent: any approved user can host a curated Spiral.
  const [hostReady] = useState(true);
  const checkedRef = useRef(false);

  useEffect(() => {
    // Device checks only matter when starting now — scheduling for later
    // must not prompt for microphone access.
    if (when !== "now" || checkedRef.current) return;
    checkedRef.current = true;
    (async () => {
      const result = await acquireCircleDevice("microphone");
      if (result.ok) {
        result.stream.getTracks().forEach(t => t.stop());
        setMicReady(true);
      } else {
        setMicReady(false);
        setMicError(result.message);
      }
    })();
  }, [when]);

  useEffect(() => {
    if (format !== "video") {
      setCamReady(null);
      setCamError(null);
      return;
    }
    (async () => {
      const result = await acquireCircleDevice("camera");
      if (result.ok) {
        result.stream.getTracks().forEach(t => t.stop());
        setCamReady(true);
      } else {
        setCamReady(false);
        setCamError(result.message);
      }
    })();
  }, [format]);

  const circleName = circle.neighborhood_name ? `${circle.neighborhood_name} Spiral` : `${circle.city_display} Spiral`;

  const canStart = hostReady && title.trim().length > 0 && micReady === true && (format !== "video" ? true : camReady === true) && maxSpeakers > 0;
  const scheduledStartMs = startAtLocal ? new Date(startAtLocal).getTime() : NaN;
  const canSchedule = hostReady && title.trim().length > 0 && maxSpeakers > 0
    && Number.isFinite(scheduledStartMs) && scheduledStartMs > Date.now();

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-4"
      onClick={onClose}
    >
      <motion.div
        initial={{ y: 32, scale: 0.97 }}
        animate={{ y: 0, scale: 1 }}
        exit={{ y: 32, scale: 0.97 }}
        transition={{ type: "spring", bounce: 0.2 }}
        className="bg-card border border-border rounded-2xl p-6 w-full max-w-sm space-y-5 max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between">
          <div>
            <div className="font-black text-base">Host a Spiral</div>
            <div className="text-xs text-muted-foreground mt-0.5">{circleName}</div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-muted -mt-1 -mr-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Start now / Schedule for later */}
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="When should this Spiral happen?">
          <button
            onClick={() => setWhen("now")}
            aria-pressed={when === "now"}
            className={`px-3 py-2.5 rounded-xl text-xs font-black border transition-all ${
              when === "now"
                ? "border-primary bg-primary/15 text-primary"
                : "border-border text-muted-foreground hover:border-primary/30"
            }`}
          >
            Start now
          </button>
          <button
            onClick={() => setWhen("later")}
            aria-pressed={when === "later"}
            className={`px-3 py-2.5 rounded-xl text-xs font-black border transition-all flex items-center justify-center gap-1.5 ${
              when === "later"
                ? "border-primary bg-primary/15 text-primary"
                : "border-border text-muted-foreground hover:border-primary/30"
            }`}
          >
            <CalendarClock className="w-3.5 h-3.5" /> Schedule for later
          </button>
        </div>

        {/* Title input */}
        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Spiral Title</div>
          <input
            value={title}
            onChange={e => setTitle(e.target.value.slice(0, 140))}
            placeholder="e.g. Southside Community Conversation"
            style={{ fontSize: "16px" }}
            className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
          />
        </div>

        {/* Description input */}
        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Description (optional)</div>
          <textarea
            value={description}
            onChange={e => setDescription(e.target.value.slice(0, 500))}
            placeholder="What's this Spiral about? e.g. Discuss neighborhood safety and development."
            rows={2}
            className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary resize-none"
          />
        </div>

        {/* Topic input */}
        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Topic / Category (optional)</div>
          <input
            value={topic}
            onChange={e => setTopic(e.target.value.slice(0, 100))}
            placeholder="e.g. Safety, Education, Development"
            style={{ fontSize: "16px" }}
            className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
          />
        </div>

        {/* Speaker limit */}
        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Speaker Limit</div>
          <div className="flex gap-1.5 flex-wrap">
            {SPEAKER_LIMIT_OPTIONS.map(n => (
              <button
                key={n}
                onClick={() => setMaxSpeakers(n)}
                className={`px-3 py-1.5 rounded-xl text-xs font-black border transition-all ${
                  maxSpeakers === n
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:border-primary/30"
                }`}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="text-[10px] text-muted-foreground">
            Max microphone slots (you + up to {maxSpeakers - 1} speakers)
          </div>
        </div>

        {/* Format picker */}
        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Format</div>
          <div className="grid grid-cols-2 gap-2">
            {(["audio", "video"] as const).map(f => (
              <button
                key={f}
                onClick={() => setFormat(f)}
                className={`flex flex-col items-center gap-2 p-4 rounded-xl border transition-all ${
                  format === f
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:border-primary/30"
                }`}
              >
                <span className="text-2xl">{f === "audio" ? "🎤" : "🎥"}</span>
                <span className="text-xs font-black">{f === "audio" ? "Audio Spiral" : "Video Spiral"}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Start time (schedule for later) */}
        {when === "later" && (
          <div className="space-y-2">
            <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Starts at</div>
            <input
              type="datetime-local"
              value={startAtLocal}
              min={toLocalInputValue(new Date())}
              onChange={e => setStartAtLocal(e.target.value)}
              style={{ fontSize: "16px" }}
              className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
            />
            <div className="text-[10px] text-muted-foreground">
              Shown to neighbors in their own local time. People who follow this Spiral can ask to be notified when it starts.
            </div>
            {Number.isFinite(scheduledStartMs) && scheduledStartMs <= Date.now() && (
              <div className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                Pick a start time in the future — or switch to Start now.
              </div>
            )}
            {/* Weekly series (slice vi): each occurrence is its own
                scheduled session; one can be skipped without ending
                the series. */}
            <label className="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={repeatWeekly}
                onChange={(event) => setRepeatWeekly(event.target.checked)}
                className="mt-0.5 accent-primary"
              />
              <span className="text-xs text-muted-foreground">
                <span className="block font-semibold text-foreground">Repeat weekly</span>
                Same day and time each week. You can skip a single week or end the series any time.
              </span>
            </label>
            {repeatWeekly && (
              <div className="flex items-center gap-2">
                <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Weeks</div>
                <input
                  type="number"
                  min={2}
                  max={52}
                  value={repeatCount}
                  onChange={e => setRepeatCount(Math.min(52, Math.max(2, Number(e.target.value) || 2)))}
                  style={{ fontSize: "16px" }}
                  className="w-20 px-3 py-2 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
                />
                <div className="text-[10px] text-muted-foreground">including the first session</div>
              </div>
            )}
          </div>
        )}

        {/* Device checks */}
        {when === "now" && (
        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Device Check</div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2"><Mic className="w-4 h-4 text-muted-foreground" /> Microphone</span>
              {micReady === null && <span className="text-xs text-muted-foreground animate-pulse">Checking…</span>}
              {micReady === true && <span className="text-xs font-bold text-green-400">🟢 Ready</span>}
              {micReady === false && <span className="text-xs font-bold text-red-400">🔴 Not available</span>}
            </div>
            {format === "video" && (
              <div className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2"><Video className="w-4 h-4 text-muted-foreground" /> Camera</span>
                {camReady === null && <span className="text-xs text-muted-foreground animate-pulse">Checking…</span>}
                {camReady === true && <span className="text-xs font-bold text-green-400">🟢 Ready</span>}
                {camReady === false && <span className="text-xs font-bold text-red-400">🔴 Not available</span>}
              </div>
            )}
          </div>
          {micReady === false && (
            <div className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
              {micError ?? "Microphone is not available. Check your browser settings and try again."}
            </div>
          )}
          {format === "video" && camReady === false && (
            <div className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
              {camError ?? "Camera is not available. Check your browser settings and try again."}
            </div>
          )}
        </div>
        )}

        {/* Start / schedule button */}
        <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-muted-foreground">
          Choose a neighborhood or city-wide Spiral to host. No GPS or Map Locator check is required.
        </div>
        <label className="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={recordingAllowed}
            onChange={(event) => setRecordingAllowed(event.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span className="text-xs text-muted-foreground">
            <span className="block font-semibold text-foreground">Allow recording for this session</span>
            Recording is off unless you explicitly enable it. Everyone in the Spiral must acknowledge before recording can begin.
          </span>
        </label>
        {when === "now" ? (
          <Button
            className="w-full"
            disabled={starting || !canStart}
            onClick={() => onStart(circle, format === "video", title.trim(), description.trim(), topic.trim(), maxSpeakers, recordingAllowed)}
          >
            {starting ? "Starting…" : `Start ${format === "audio" ? "Audio" : "Video"} Spiral`}
          </Button>
        ) : (
          <Button
            className="w-full"
            disabled={scheduling || !canSchedule}
            onClick={() => onSchedule(circle, {
              title: title.trim(),
              description: description.trim() || undefined,
              topic: topic.trim() || undefined,
              video_enabled: format === "video",
              max_speakers: maxSpeakers,
              recording_allowed: recordingAllowed,
              scheduled_start_at: new Date(startAtLocal).toISOString(),
              ...(repeatWeekly ? { repeat_weekly: { occurrences: repeatCount } } : {}),
            })}
          >
            {scheduling ? "Scheduling…" : "Schedule Spiral"}
          </Button>
        )}
      </motion.div>
    </motion.div>
  );
}

// ── Edit a scheduled session (host only, while upcoming) ────────────────────
interface EditScheduledModalProps {
  session: ScheduledSession;
  onClose: () => void;
  onSave: (session: ScheduledSession, payload: SchedulePayload) => void;
  saving: boolean;
}

function EditScheduledModal({ session, onClose, onSave, saving }: EditScheduledModalProps) {
  const [title, setTitle] = useState(session.title);
  const [description, setDescription] = useState(session.description ?? "");
  const [topic, setTopic] = useState(session.topic ?? "");
  const [format, setFormat] = useState<"audio" | "video">(session.video_enabled ? "video" : "audio");
  const [maxSpeakers, setMaxSpeakers] = useState<number>(session.max_speakers);
  const [recordingAllowed, setRecordingAllowed] = useState(session.recording_allowed);
  const [startAtLocal, setStartAtLocal] = useState(() => toLocalInputValue(new Date(session.scheduled_start_at)));

  const startMs = startAtLocal ? new Date(startAtLocal).getTime() : NaN;
  const canSave = title.trim().length > 0 && maxSpeakers > 0
    && Number.isFinite(startMs) && startMs > Date.now();

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-4"
      onClick={onClose}
    >
      <motion.div
        initial={{ y: 32, scale: 0.97 }}
        animate={{ y: 0, scale: 1 }}
        exit={{ y: 32, scale: 0.97 }}
        transition={{ type: "spring", bounce: 0.2 }}
        className="bg-card border border-border rounded-2xl p-6 w-full max-w-sm space-y-5 max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <div>
            <div className="font-black text-base">Edit scheduled Spiral</div>
            <div className="text-xs text-muted-foreground mt-0.5">{session.circle_name ?? "Spiral"}</div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-muted -mt-1 -mr-1" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Spiral Title</div>
          <input
            value={title}
            onChange={e => setTitle(e.target.value.slice(0, 140))}
            style={{ fontSize: "16px" }}
            className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
          />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Description (optional)</div>
          <textarea
            value={description}
            onChange={e => setDescription(e.target.value.slice(0, 500))}
            rows={2}
            className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary resize-none"
          />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Topic / Category (optional)</div>
          <input
            value={topic}
            onChange={e => setTopic(e.target.value.slice(0, 100))}
            style={{ fontSize: "16px" }}
            className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
          />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Starts at</div>
          <input
            type="datetime-local"
            value={startAtLocal}
            min={toLocalInputValue(new Date())}
            onChange={e => setStartAtLocal(e.target.value)}
            style={{ fontSize: "16px" }}
            className="w-full px-3 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
          />
          {Number.isFinite(startMs) && startMs <= Date.now() && (
            <div className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
              Pick a start time in the future.
            </div>
          )}
        </div>

        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Speaker Limit</div>
          <div className="flex gap-1.5 flex-wrap">
            {SPEAKER_LIMIT_OPTIONS.map(n => (
              <button
                key={n}
                onClick={() => setMaxSpeakers(n)}
                className={`px-3 py-1.5 rounded-xl text-xs font-black border transition-all ${
                  maxSpeakers === n
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:border-primary/30"
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">Format</div>
          <div className="grid grid-cols-2 gap-2">
            {(["audio", "video"] as const).map(f => (
              <button
                key={f}
                onClick={() => setFormat(f)}
                className={`px-3 py-2.5 rounded-xl text-xs font-black border transition-all ${
                  format === f
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:border-primary/30"
                }`}
              >
                {f === "audio" ? "Audio Spiral" : "Video Spiral"}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={recordingAllowed}
            onChange={(event) => setRecordingAllowed(event.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span className="text-xs text-muted-foreground">
            <span className="block font-semibold text-foreground">Allow recording for this session</span>
            Recording is off unless you explicitly enable it. Everyone in the Spiral must acknowledge before recording can begin.
          </span>
        </label>

        <Button
          className="w-full"
          disabled={saving || !canSave}
          onClick={() => onSave(session, {
            title: title.trim(),
            description: description.trim() || undefined,
            topic: topic.trim() || undefined,
            video_enabled: format === "video",
            max_speakers: maxSpeakers,
            recording_allowed: recordingAllowed,
            scheduled_start_at: new Date(startAtLocal).toISOString(),
          })}
        >
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </motion.div>
    </motion.div>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────
export default function AudioCirclesScreen() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { currentUser } = useAppContext();

  // Pull ?neighborhood= from URL so Community → Spirals tab card navigates here correctly
  const neighborhoodParam = new URLSearchParams(search).get("neighborhood");
  const circleParam = new URLSearchParams(search).get("circle_id");

  const [city, setCity] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) || currentUser?.city?.trim() || "Fort Worth";
    } catch {
      return currentUser?.city?.trim() || "Fort Worth";
    }
  });
  const [cityInput, setCityInput] = useState(city);
  const [startingId, setStartingId] = useState<number | null>(null);
  const [schedulingId, setSchedulingId] = useState<number | null>(null);
  const [hostModal, setHostModal] = useState<CircleSummary | null>(null);
  const [myScheduled, setMyScheduled] = useState<ScheduledSession[]>([]);
  const [editingScheduled, setEditingScheduled] = useState<ScheduledSession | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<number | null>(null);
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [confirmEndSeriesId, setConfirmEndSeriesId] = useState<string | null>(null);
  const [endingSeriesId, setEndingSeriesId] = useState<string | null>(null);
  const [recordingsByCircle, setRecordingsByCircle] = useState<Map<number, Recording[]>>(new Map());
  const [recordingsOpen, setRecordingsOpen] = useState<Set<number>>(new Set());
  const [followingSet, setFollowingSet] = useState<Set<number>>(new Set());
  const [followedCircles, setFollowedCircles] = useState<CircleSummary[]>([]);
  const [followedLoading, setFollowedLoading] = useState(true);
  const [activeSection, setActiveSection] = useState<"discover" | "following">("discover");
  const [recommended, _setRecommended] = useState<RecommendedCircle[]>([]);
  const [trending, _setTrending] = useState<TrendingCircle[]>([]);
  const [nearby, _setNearby] = useState<NearbyCircle[]>([]);
  const [_discoveryLoading, _setDiscoveryLoading] = useState(false);
  const manualCitySelectionRef = useRef(false);

  // Ref for the highlighted neighborhood card (from Community tab navigation)
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const localSpiralRef = useRef<HTMLDivElement | null>(null);

  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");

  useEffect(() => {
    try { sessionStorage.setItem(SESSION_KEY, city); } catch { /* storage blocked */ }
  }, [city]);

  const fetcher = useCallback(async () => {
    const res = await fetch(
      `${base}/api/audio-circles?city=${encodeURIComponent(city.trim())}`,
      { headers: authHeaders() }
    );
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    return (data.circles ?? []) as CircleSummary[];
  }, [base, city]);

  const {
    data: circles,
    loading,
    stale,
    hasFetchedOnce,
    refresh,
  } = useCachedList<CircleSummary[]>({
    cacheKey: `niakofa_circles_cache_${city.trim().toLowerCase()}`,
    fetcher,
    pollMs: 15000,
    enabled: !!city.trim(),
  });

  const orderedCircles = useMemo(() => {
    // Server returns curated neighborhoods (max 9) + city-wide Spiral.
    return circles ?? undefined;
  }, [circles]);

  // Track which circles the user follows
  useEffect(() => {
    if (circles) {
      setFollowingSet(new Set(circles.filter(c => c.is_following).map(c => c.id)));
    }
  }, [circles]);

  // Load the "Following" list separately from the city-scoped list
  useEffect(() => {
    let cancelled = false;
    setFollowedLoading(true);
    fetch(`${base}/api/audio-circles/followed`, { headers: authHeaders() })
      .then(r => r.ok ? r.json() : { followed: [] })
      .then(data => { if (!cancelled) setFollowedCircles(data.followed ?? []); })
      .catch(reportClientSideEffectFailure("pages.audio-circles.followed"))
      .finally(() => { if (!cancelled) setFollowedLoading(false); });
    return () => { cancelled = true; };
  }, [base]);

  // Scroll to the highlighted neighborhood when circles load
  useEffect(() => {
    if (neighborhoodParam && highlightRef.current) {
      setTimeout(() => highlightRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 300);
    }
  }, [neighborhoodParam, circles]);

  const startRoom = async (circle: CircleSummary, video_enabled = false, title: string, description: string, topic: string, maxSpeakers = 12, recordingAllowed = false) => {
    setStartingId(circle.id);
    try {
      const res = await fetch(`${base}/api/audio-circles/${circle.id}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ title, video_enabled, description: description || undefined, topic: topic || undefined, max_speakers: maxSpeakers, recording_allowed: recordingAllowed }),
      });
      const data = await res.json();
      if (res.status === 409 && data.session_id) {
        setHostModal(null);
        setLocation(SPIRALS_PATHS.room(data.session_id));
        return;
      }
      if (!res.ok) {
        toast({ title: "Couldn't start the Spiral", description: data.error ?? "Try again in a moment.", variant: "destructive" });
        return;
      }
      setHostModal(null);
      await refresh();
      setLocation(SPIRALS_PATHS.room(data.session.id));
    } catch {
      toast({ title: "Couldn't start the Spiral", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setStartingId(null);
    }
  };

  const loadMyScheduled = useCallback(async () => {
    try {
      // The host's own sessions in every status (slice v) — started,
      // expired, and cancelled sessions stay visible here honestly
      // instead of silently dropping out of the upcoming list.
      const res = await fetch(`${base}/api/audio-circles/my-scheduled-sessions`, { headers: authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      setMyScheduled((data.scheduled_sessions ?? []) as ScheduledSession[]);
    } catch (err) {
      reportClientSideEffectFailure("pages.audio-circles.my-scheduled")(err);
    }
  }, [base]);

  const [startingScheduledId, setStartingScheduledId] = useState<number | null>(null);

  const startScheduled = async (session: ScheduledSession) => {
    setStartingScheduledId(session.id);
    try {
      const res = await fetch(`${base}/api/audio-circle-scheduled-sessions/${session.id}/start`, {
        method: "POST",
        headers: { ...authHeaders() },
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.session_id) {
        // Already live (this or another start won) — go to the room.
        setLocation(SPIRALS_PATHS.room(data.session_id));
        return;
      }
      if (!res.ok) {
        toast({ title: "Couldn't start the Spiral", description: data.error ?? "Try again in a moment.", variant: "destructive" });
        await loadMyScheduled();
        return;
      }
      setLocation(SPIRALS_PATHS.room(data.session.id));
    } catch {
      toast({ title: "Couldn't start the Spiral", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setStartingScheduledId(null);
    }
  };

  useEffect(() => { void loadMyScheduled(); }, [loadMyScheduled]);

  const scheduleSession = async (circle: CircleSummary, payload: SchedulePayload) => {
    setSchedulingId(circle.id);
    try {
      const res = await fetch(`${base}/api/audio-circles/${circle.id}/schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        toast({ title: "Couldn't schedule the Spiral", description: data.error ?? "Try again in a moment.", variant: "destructive" });
        return;
      }
      setHostModal(null);
      const seriesCount = Array.isArray(data.scheduled_sessions) ? data.scheduled_sessions.length : 1;
      toast({
        title: seriesCount > 1 ? "Weekly series scheduled" : "Spiral scheduled",
        description: seriesCount > 1
          ? `${payload.title} · ${seriesCount} weekly sessions from ${formatScheduledWhen(payload.scheduled_start_at)}`
          : `${payload.title} · ${formatScheduledWhen(payload.scheduled_start_at)}`,
      });
      await loadMyScheduled();
    } catch {
      toast({ title: "Couldn't schedule the Spiral", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setSchedulingId(null);
    }
  };

  const saveScheduledEdit = async (session: ScheduledSession, payload: SchedulePayload) => {
    setSavingEdit(true);
    try {
      const res = await fetch(`${base}/api/audio-circle-scheduled-sessions/${session.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        toast({ title: "Couldn't save changes", description: data.error ?? "Try again in a moment.", variant: "destructive" });
        return;
      }
      setEditingScheduled(null);
      toast({ title: "Scheduled Spiral updated" });
      await loadMyScheduled();
    } catch {
      toast({ title: "Couldn't save changes", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setSavingEdit(false);
    }
  };

  const cancelScheduled = async (session: ScheduledSession) => {
    setCancellingId(session.id);
    try {
      const res = await fetch(`${base}/api/audio-circle-scheduled-sessions/${session.id}/cancel`, {
        method: "POST",
        headers: { ...authHeaders() },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ title: "Couldn't cancel the Spiral", description: data.error ?? "Try again in a moment.", variant: "destructive" });
        return;
      }
      setConfirmCancelId(null);
      // Reload so the session stays visible, honestly labelled Cancelled.
      await loadMyScheduled();
      toast({ title: "Scheduled Spiral cancelled", description: session.title });
    } catch {
      toast({ title: "Couldn't cancel the Spiral", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setCancellingId(null);
    }
  };

  const endSeries = async (session: ScheduledSession) => {
    if (!session.series_id) return;
    setEndingSeriesId(session.series_id);
    try {
      const res = await fetch(`${base}/api/audio-circle-scheduled-series/${session.series_id}/end`, {
        method: "POST",
        headers: { ...authHeaders() },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ title: "Couldn't end the series", description: data.error ?? "Try again in a moment.", variant: "destructive" });
        return;
      }
      setConfirmEndSeriesId(null);
      await loadMyScheduled();
      toast({
        title: "Series ended",
        description: `${data.cancelled_count ?? 0} upcoming session${data.cancelled_count === 1 ? "" : "s"} cancelled — everyone who signed up was notified.`,
      });
    } catch {
      toast({ title: "Couldn't end the series", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setEndingSeriesId(null);
    }
  };

  const joinRoom = (sessionId: number) => setLocation(SPIRALS_PATHS.room(sessionId));

  const shareCircle = (circle: CircleSummary, live: LiveSessionSummary) => {
    const url = `${window.location.origin}${SPIRALS_PATHS.room(live.id)}`;
    if (navigator.share) {
      navigator.share({ title: circle.neighborhood_name ? `${circle.neighborhood_name} Spiral` : `${circle.city_display} Spiral`, url }).catch(reportClientSideEffectFailure("pages.audio-circles.share"));
    } else {
      navigator.clipboard.writeText(url).then(() => {
        toast({ title: "Link copied!", description: "Share it with your neighbors." });
      }).catch(() => {
        toast({ title: "Spiral link", description: url });
      });
    }
  };

  const toggleFollow = async (circle: CircleSummary) => {
    const isFollowing = followingSet.has(circle.id);
    // Optimistic update
    setFollowingSet(prev => {
      const next = new Set(prev);
      if (isFollowing) next.delete(circle.id);
      else next.add(circle.id);
      return next;
    });
    try {
      const endpoint = isFollowing ? "unfollow" : "follow";
      const res = await fetch(`${base}/api/audio-circles/${circle.id}/${endpoint}`, {
        method: "POST",
        headers: { ...authHeaders() },
      });
      if (!res.ok) throw new Error(String(res.status));
      toast({
        title: isFollowing ? "Unfollowed" : "Following",
        description: isFollowing
          ? "You won't get notified when this Spiral goes live."
          : "You'll get notified when this Spiral goes live.",
      });
    } catch {
      // Revert on error
      setFollowingSet(prev => {
        const next = new Set(prev);
        if (isFollowing) next.add(circle.id);
        else next.delete(circle.id);
        return next;
      });
      toast({ title: "Couldn't update follow status", description: "Try again in a moment.", variant: "destructive" });
    }
  };

  const loadRecordings = async (circleId: number) => {
    const nextOpen = new Set(recordingsOpen);
    if (nextOpen.has(circleId)) {
      nextOpen.delete(circleId);
      setRecordingsOpen(nextOpen);
      return;
    }
    try {
      const res = await fetch(`${base}/api/audio-circles/${circleId}/recordings`, { headers: authHeaders() });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      setRecordingsByCircle(prev => new Map(prev).set(circleId, data.recordings ?? []));
      nextOpen.add(circleId);
      setRecordingsOpen(nextOpen);
    } catch {
      toast({ title: "Couldn't load recordings", description: "Try again in a moment.", variant: "destructive" });
    }
  };

  return (
    <div className="min-h-screen bg-background pb-24">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border px-4 py-3 flex items-center gap-3">
        <button onClick={() => setLocation("/community")} aria-label="Back to Community" className="min-w-11 min-h-11 flex items-center justify-center -ml-2 rounded-full hover:bg-muted">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="font-black text-lg flex items-center gap-2">
            <SpiralMark className="w-5 h-5 text-primary" /> Spirals
          </h1>
          <p className="text-xs text-muted-foreground">Live voice & video rooms for your neighborhood</p>
        </div>
        {stale && circles && circles.length > 0 && (
          <div className="flex items-center gap-1 text-xs text-muted-foreground/70">
            <WifiOff className="w-3 h-3" />
            <span>Reconnecting…</span>
          </div>
        )}
      </div>

      <div className="p-4 space-y-4">
        <div className="bg-gradient-to-br from-primary/20 via-primary/5 to-background border border-primary/30 rounded-2xl p-4">
          <p className="text-xs text-muted-foreground leading-relaxed">
            Think call-in radio, live. Host a room, raise your hand to speak, or just listen in.
            Each city has curated neighborhood Spirals plus a city-wide Spiral. Follow a Spiral
            to get notified when it goes live — no GPS required.
          </p>
        </div>

         {/* GPS / Map Locator checkpoint removed — curated location-independent Spirals */}

        {/* Discover / Following tabs */}
        <div className="flex items-center border-b border-border -mb-1">
          <button
            onClick={() => setActiveSection("discover")}
            className={`min-h-11 flex items-center px-1 mr-4 text-sm font-bold border-b-2 transition-colors ${activeSection === "discover" ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}
          >
            Discover
          </button>
          <button
            onClick={() => setActiveSection("following")}
            className={`min-h-11 px-1 text-sm font-bold border-b-2 transition-colors flex items-center gap-1.5 ${activeSection === "following" ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}
          >
            Following
            {followedCircles.length > 0 && (
              <span className="text-[9px] font-black bg-primary/15 text-primary border border-primary/30 rounded-full px-1.5 py-0.5">{followedCircles.length}</span>
            )}
          </button>
        </div>

        {/* Live Now — trending rooms across all cities */}
        {activeSection === "discover" && trending.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-primary" />
              <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                Trending Now · {trending.length}
              </div>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 scrollbar-thin">
              {trending.slice(0, 8).map(t => (
                <button
                  key={t.id}
                  onClick={() => t.live_session && joinRoom(t.live_session.id)}
                  className="bg-card border border-border rounded-2xl p-3 flex flex-col gap-2 min-w-[200px] shrink-0 hover:border-primary/40 transition-colors text-left"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-lg">{t.neighborhood_emoji ?? "🌆"}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-black truncate">{t.neighborhood_name ?? t.name}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{t.city_display}</div>
                    </div>
                    {t.live_session && (
                      <span className="flex items-center gap-1 text-[9px] font-black text-green-400">
                        <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                        LIVE
                      </span>
                    )}
                  </div>
                  {t.live_session && (
                    <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                      <span className="flex items-center gap-0.5"><Users className="w-2.5 h-2.5" /> {t.participant_count}</span>
                      <span className="flex items-center gap-0.5"><Mic className="w-2.5 h-2.5" /> {t.live_session.speaker_count}</span>
                      {t.live_session.video_enabled && <Video className="w-2.5 h-2.5 text-primary" />}
                    </div>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Recommended for you */}
        {activeSection === "discover" && recommended.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <Crown className="w-3.5 h-3.5 text-amber-400" />
              <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                Recommended · {recommended.length}
              </div>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 scrollbar-thin">
              {recommended.slice(0, 6).map(r => (
                <button
                  key={r.id}
                  onClick={() => r.live_session && joinRoom(r.live_session.id)}
                  className="bg-card border border-border rounded-2xl p-3 flex flex-col gap-2 min-w-[200px] shrink-0 hover:border-primary/40 transition-colors text-left"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-lg">{r.neighborhood_emoji ?? "🌆"}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-black truncate">{r.neighborhood_name ?? r.name}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{r.city_display}</div>
                    </div>
                  </div>
                  <div className="text-[9px] text-primary/70 italic truncate">{r.reason}</div>
                  {r.live_session && (
                    <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                      <span className="flex items-center gap-0.5"><Users className="w-2.5 h-2.5" /> {r.live_session.listener_count + r.live_session.speaker_count}</span>
                      <span className="flex items-center gap-1 text-[9px] font-black text-green-400">
                        <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" /> LIVE
                      </span>
                    </div>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Nearby cities */}
        {activeSection === "discover" && nearby.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-muted-foreground" />
              <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                Nearby Cities · {nearby.length}
              </div>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 scrollbar-thin">
              {nearby.slice(0, 6).map(n => (
                <button
                  key={n.id}
                  onClick={() => {
                    manualCitySelectionRef.current = true;
                    setCity(n.city_display);
                    setCityInput(n.city_display);
                  }}
                  className="bg-card border border-border rounded-2xl p-3 flex flex-col gap-1 min-w-[180px] shrink-0 hover:border-primary/40 transition-colors text-left"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-lg">{n.neighborhood_emoji ?? "🌆"}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-black truncate">{n.neighborhood_name ?? n.name}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{n.city_display}</div>
                    </div>
                  </div>
                  <div className="text-[9px] text-muted-foreground">{n.distance_km.toFixed(0)} km away</div>
                  {n.live_session && (
                    <span className="flex items-center gap-1 text-[9px] font-black text-green-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" /> LIVE
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Following section */}
        {activeSection === "following" && (
          <div className="space-y-3">
            {followedLoading ? (
              <div className="text-center text-sm text-muted-foreground py-6">Loading…</div>
            ) : followedCircles.length === 0 ? (
              <div className="bg-card/50 border border-dashed border-border rounded-2xl p-6 text-center space-y-2">
                <Bell className="w-8 h-8 text-muted-foreground/30 mx-auto" />
                <div className="text-sm font-bold text-muted-foreground">No followed Spirals yet</div>
                <div className="text-xs text-muted-foreground/60">Follow a Spiral and you'll get notified the moment it goes live.</div>
              </div>
            ) : (
              followedCircles.map((circle) => {
                const isFollowing = followingSet.has(circle.id);
                return (
                  <div key={circle.id} className="bg-card border border-border rounded-2xl p-4 flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center text-xl shrink-0">
                      {circle.neighborhood_emoji ?? "🌆"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="font-black text-sm">{circle.neighborhood_name ?? `${circle.city_display} (city-wide)`}</div>
                      <div className="text-xs text-muted-foreground">{circle.city_display}</div>
                    </div>
                    <button
                      onClick={() => toggleFollow(circle)}
                      className={`p-2.5 rounded-xl border transition-colors shrink-0 ${
                        isFollowing
                          ? "border-primary/40 text-primary"
                          : "border-border text-muted-foreground hover:text-primary hover:border-primary/40"
                      }`}
                      title={isFollowing ? "Unfollow" : "Follow"}
                    >
                      {isFollowing ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
                    </button>
                  </div>
                );
              })
            )}
            {followedCircles.length > 0 && (
              <UpcomingSpiralsSection
                heading="Upcoming in Spirals you follow"
                circleIds={followedCircles.map((c) => c.id)}
              />
            )}
          </div>
        )}

        {/* Discover section */}
        {activeSection === "discover" && (
        <>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            manualCitySelectionRef.current = true;
            setCity(cityInput);
          }}
        >
          <input
            value={cityInput}
            onChange={(e) => setCityInput(e.target.value)}
            placeholder="Search a city…"
            style={{ fontSize: "16px" }}
            className="flex-1 px-3 py-2.5 bg-card border border-border rounded-xl text-sm focus:outline-none focus:border-primary"
          />
          <Button type="submit" size="icon" variant="outline"><Search className="w-4 h-4" /></Button>
        </form>

        {/* My scheduled Spirals — host management (edit / cancel) */}
        {myScheduled.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <CalendarClock className="w-3.5 h-3.5 text-primary" />
              <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                My Scheduled Spirals · {myScheduled.length}
              </div>
            </div>
            <div className="space-y-2">
              {myScheduled.map(session => (
                <div key={session.id} className="bg-card border border-border rounded-2xl p-4 space-y-2">
                  <div className="flex items-start gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="font-black text-sm truncate">{session.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {session.circle_name ?? "Spiral"} · {formatScheduledWhen(session.scheduled_start_at)}
                      </div>
                      {session.status === "started" && (
                        <div className="mt-1 text-[11px] font-bold text-primary">Started — this Spiral went live</div>
                      )}
                      {session.status === "expired" && (
                        <div className="mt-1 text-[11px] font-bold text-destructive">Expired — this session was not started</div>
                      )}
                      {session.status === "cancelled" && (
                        <div className="mt-1 text-[11px] font-bold text-muted-foreground">Cancelled</div>
                      )}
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
                  {session.status === "started" && session.started_session_id != null && (
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        className="flex-1"
                        onClick={() => joinRoom(session.started_session_id!)}
                      >
                        <Play className="w-3.5 h-3.5 mr-1.5" /> Join live Spiral
                      </Button>
                    </div>
                  )}
                  {session.status === "scheduled" && (
                  <div className="flex items-center gap-2">
                    {isStartableScheduled(session) && (
                      <Button
                        size="sm"
                        className="flex-1"
                        disabled={startingScheduledId === session.id}
                        onClick={() => void startScheduled(session)}
                      >
                        <Play className="w-3.5 h-3.5 mr-1.5" /> {startingScheduledId === session.id ? "Starting…" : "Start now"}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      onClick={() => setEditingScheduled(session)}
                    >
                      <Pencil className="w-3.5 h-3.5 mr-1.5" /> Edit
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      onClick={() => void downloadSpiralCalendarInvite(session.id)}
                    >
                      <CalendarPlus className="w-3.5 h-3.5 mr-1.5" /> Add to Calendar
                    </Button>
                    {confirmCancelId === session.id ? (
                      <>
                        <Button
                          variant="destructive"
                          size="sm"
                          className="flex-1"
                          disabled={cancellingId === session.id}
                          onClick={() => void cancelScheduled(session)}
                        >
                          {cancellingId === session.id ? "Cancelling…" : "Confirm cancel"}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setConfirmCancelId(null)}
                        >
                          Keep it
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        onClick={() => setConfirmCancelId(session.id)}
                      >
                        Cancel session
                      </Button>
                    )}
                  </div>
                  )}
                  {session.status === "scheduled" && session.series_id && (
                  <div className="flex items-center gap-2">
                    {confirmEndSeriesId === session.series_id ? (
                      <>
                        <Button
                          variant="destructive"
                          size="sm"
                          className="flex-1"
                          disabled={endingSeriesId === session.series_id}
                          onClick={() => void endSeries(session)}
                        >
                          {endingSeriesId === session.series_id ? "Ending…" : "Confirm end series"}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setConfirmEndSeriesId(null)}
                        >
                          Keep series
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        onClick={() => setConfirmEndSeriesId(session.series_id)}
                      >
                        End series
                      </Button>
                    )}
                  </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Upcoming scheduled Spirals — discovery with RSVP (slice iii) */}
        <UpcomingSpiralsSection />

        {orderedCircles && orderedCircles.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Hosting in {orderedCircles[0].city_display}
            </p>
          </div>
        )}

        {loading && (
          <div className="text-center text-sm text-muted-foreground py-8">Loading Spirals…</div>
        )}

        {!loading && !circles && hasFetchedOnce && (
          <div className="bg-card/50 border border-dashed border-border rounded-2xl p-6 text-center space-y-3">
            <WifiOff className="w-8 h-8 text-muted-foreground/40 mx-auto" />
            <div className="text-sm font-bold text-muted-foreground">Couldn't load Spirals</div>
            <div className="text-xs text-muted-foreground/60">We had trouble reaching the server. Check your connection and try again.</div>
            <button
              onClick={refresh}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-primary bg-primary/10 border border-primary/20 px-4 py-2 rounded-xl active:scale-95 transition-transform"
            >
              Try again
            </button>
          </div>
        )}

        {circles?.length === 0 && !loading && (
          <div className="bg-card/50 border border-dashed border-border rounded-2xl p-6 text-center">
            <div className="text-sm font-bold text-muted-foreground">No Spirals yet for {city}</div>
            <div className="text-xs text-muted-foreground/60 mt-1">Try a different city, or check back soon.</div>
          </div>
        )}

        <div className="space-y-3">
          {orderedCircles?.map((circle, i) => {
            const live = circle.live_session;
            const isFollowing = followingSet.has(circle.id);
            const isVerifiedLocal = false;
            const isHighlighted = (circleParam != null && String(circle.id) === circleParam)
              || (neighborhoodParam != null && circle.neighborhood_name?.toLowerCase() === neighborhoodParam.toLowerCase());
            return (
              <motion.div
                key={circle.id}
                ref={(node) => {
                  if (isHighlighted) highlightRef.current = node;
                  if (isVerifiedLocal) localSpiralRef.current = node;
                }}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.03 }}
                className={`bg-card border rounded-2xl overflow-hidden transition-all ${
                  live
                    ? "border-primary/50"
                    : isHighlighted
                      ? "border-primary/60 ring-1 ring-primary/30"
                      : "border-border"
                }`}
              >
                {/* Spiral header */}
                <div className="p-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center text-xl shrink-0">
                      {circle.neighborhood_emoji ?? "🌆"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="font-black text-sm">{circle.neighborhood_name ?? `${circle.city_display} (city-wide)`}</div>
                        {live && (
                          <span className="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 border border-red-500/30 flex items-center gap-1">
                            <Radio className="w-2.5 h-2.5" /> Live
                          </span>
                        )}
                        {isFollowing && (
                          <span className="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/15 text-primary border border-primary/30 flex items-center gap-1">
                            <Bell className="w-2.5 h-2.5" /> Following
                          </span>
                        )}
                      </div>
                      {live ? (
                        <div className="mt-1 space-y-1">
                          <div className="text-xs text-muted-foreground truncate">
                            "{live.title}"
                          </div>
                          <div className="flex items-center gap-3 text-[11px] text-muted-foreground flex-wrap">
                            <span className="flex items-center gap-1"><Crown className="w-3 h-3 text-amber-400" /> {live.host_name}</span>
                            <span className="flex items-center gap-1"><Mic className="w-3 h-3" /> {live.speaker_count} speaker{live.speaker_count !== 1 ? "s" : ""}</span>
                            <span className="flex items-center gap-1"><Users className="w-3 h-3" /> {live.listener_count} audience</span>
                            {live.video_enabled && <span className="flex items-center gap-1 text-primary"><Video className="w-3 h-3" /> Video</span>}
                            {live.is_recording && <span className="flex items-center gap-1 text-red-400"><Radio className="w-3 h-3" /> Recording</span>}
                          </div>
                        </div>
                      ) : (
                        <div className="text-xs text-muted-foreground mt-0.5">No live session right now</div>
                      )}
                    </div>
                    
                  </div>

                  {/* Topic tag */}
                  {live?.topic && (
                    <div className="mt-2">
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border">
                        {live.topic}
                      </span>
                    </div>
                  )}
                  {/* Description */}
                  {live?.description && (
                    <div className="mt-1.5 text-[11px] text-muted-foreground/70 line-clamp-2 leading-relaxed">
                      {live.description}
                    </div>
                  )}

                  {/* Action buttons */}
                  <div className="mt-3 flex items-center gap-2">
                    {live ? (
                      <>
                        <Button className="flex-1" onClick={() => joinRoom(live.id)}>
                          Join Spiral
                        </Button>
                        <button
                          onClick={() => shareCircle(circle, live)}
                          className="p-2.5 rounded-xl border border-border hover:border-primary/40 text-muted-foreground hover:text-primary transition-colors"
                          title="Share this Spiral"
                          aria-label="Share this Spiral"
                        >
                          <Share2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => toggleFollow(circle)}
                          className={`p-2.5 rounded-xl border transition-colors ${
                            isFollowing
                              ? "border-primary/40 text-primary"
                              : "border-border text-muted-foreground hover:text-primary hover:border-primary/40"
                          }`}
                          title={isFollowing ? "Unfollow this Spiral" : "Follow this Spiral for live notifications"}
                          aria-label={isFollowing ? "Unfollow this Spiral" : "Follow this Spiral for live notifications"}
                        >
                          {isFollowing ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
                        </button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          className="flex-1"
                          disabled={startingId === circle.id}
                          onClick={() => setHostModal(circle)}
                        >
                          {startingId === circle.id ? "Starting…" : "Host a Spiral"}
                        </Button>
                        <button
                          onClick={() => toggleFollow(circle)}
                          className={`p-2.5 rounded-xl border transition-colors ${
                            isFollowing
                              ? "border-primary/40 text-primary"
                              : "border-border text-muted-foreground hover:text-primary hover:border-primary/40"
                          }`}
                          title={isFollowing ? "Unfollow this Spiral" : "Follow this Spiral for live notifications"}
                          aria-label={isFollowing ? "Unfollow this Spiral" : "Follow this Spiral for live notifications"}
                        >
                          {isFollowing ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => loadRecordings(circle.id)}
                      className="text-[11px] font-bold text-primary underline underline-offset-2 shrink-0"
                    >
                      {recordingsOpen.has(circle.id) ? "Hide recordings" : "Past recordings"}
                    </button>
                  </div>
                </div>

                {/* Recordings */}
                {recordingsOpen.has(circle.id) && (
                  <div className="border-t border-border p-4 space-y-2 bg-background/50">
                    {(recordingsByCircle.get(circle.id) ?? []).length === 0 ? (
                      <div className="text-xs text-muted-foreground">No recordings yet.</div>
                    ) : (
                      (recordingsByCircle.get(circle.id) ?? []).map(recording => (
                        <div key={recording.id} className="rounded-xl bg-card p-3">
                          <div className="text-xs font-bold truncate">{recording.title}</div>
                          <div className="text-[10px] text-muted-foreground mb-2">
                            Hosted by {recording.host_name ?? "a former member"}
                          </div>
                          <audio controls preload="none" src={recording.recording_url} className="w-full h-9" />
                        </div>
                      ))
                    )}
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>
        </> // end discover section
        )}
      </div>

      {/* Host pre-join modal */}
      <AnimatePresence>
        {hostModal && (
          <HostCircleModal
            circle={hostModal}
            onClose={() => setHostModal(null)}
            onStart={startRoom}
            onSchedule={scheduleSession}
            starting={startingId === hostModal.id}
            scheduling={schedulingId === hostModal.id}
            base={base}
          />
        )}
        {editingScheduled && (
          <EditScheduledModal
            session={editingScheduled}
            onClose={() => setEditingScheduled(null)}
            onSave={saveScheduledEdit}
            saving={savingEdit}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
