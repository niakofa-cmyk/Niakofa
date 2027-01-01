import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

import type { ReactNode } from "react";
import { createContext, useContext, useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import type { User } from "@workspace/api-client-react";
import { useUpdateUserLocation, useUpdateHelperMode } from "@workspace/api-client-react";
import { useWebSocket } from "./useWebSocket";
import { wsStart, wsRegister, wsUnregister, wsSubscribe, type WsEventType } from "./wsClient";
import { GratitudeModal } from "../components/GratitudeModal";
import { clearToken, getToken } from "./auth";
import { safeStorage } from "./safeStorage";
import { getIpLocation } from "./locale-utils";
import { toast } from "../hooks/use-toast";
import { publishMapLocation } from "./spiralLocationStore";
import { PUBLIC_PAGE_PATHS, normalizePublicPathname } from "./public-paths";
import { Z_MODAL } from "./zLayers";
import i18n, { clearSessionLanguage } from "../i18n";

export interface Location {
  lat: number;
  lng: number;
  heading?: number | null;
  speed?: number | null;
  accuracy?: number | null;
  capturedAt?: number;
  source?: "gps" | "ip";
  /** True when coordinates are intentionally generalized for privacy. */
  privacyProtected?: boolean;
}

interface UserPlace {
  city: string | null;
  county: string | null;
  state: string | null;
  label?: string | null;
}

interface AppContextType {
  currentUser: User | null;
  setCurrentUser: (user: User | null) => void;
  helperModeActive: boolean;
  setHelperModeActive: (active: boolean) => void;
  myLocation: Location | null;
  activeRequestId: number | null;
  setActiveRequestId: (id: number | null) => void;
  userPlace: UserPlace | null;
  setUserPlace: (place: UserPlace | null) => void;
  logout: () => void;
  /** Nia kill-switch: null = loading, false = disabled, true = enabled.
   *  Single source of truth — polled every 60s + instant via WS.
   *  All components that render any part of Nia must read this value. */
  niaEnabled: boolean | null;
  /** Map screen only: BottomNav is collapsed to a small tap-to-open handle
   *  by default on "/" so its ~64-90px bar never overlaps MapControlsPanel's
   *  bottom-perched buttons. False everywhere else (nav always shown there).
   *  Lives here (not local BottomNav state) so map.tsx can recede its own
   *  floating controls while the nav is pulled open. */
  mapNavOpen: boolean;
  setMapNavOpen: (open: boolean) => void;
  /** Map-screen settings Drawer open state — set true from the Sankofa bird
   *  menu's "Map Settings" tab (BottomNav), consumed by MapControlsPanel to
   *  open its filter/layer Drawer without a dedicated left-corner button. */
  mapSettingsOpen: boolean;
  setMapSettingsOpen: (open: boolean) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

// Calculate heading between two lat/lng positions (degrees, 0=North)
function calcHeading(from: Location, to: Location): number {
  const dLng = (to.lng - from.lng) * (Math.PI / 180);
  const lat1 = from.lat * (Math.PI / 180);
  const lat2 = to.lat * (Math.PI / 180);
  const x = Math.sin(dLng) * Math.cos(lat2);
  const y = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
}

// Haversine distance in meters
function distanceMeters(a: Location, b: Location): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const aa =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(aa), Math.sqrt(1 - aa));
}

// Exponential moving average — smooths GPS jitter
function emaSmooth(prev: number, next: number, alpha = 0.3): number {
  return alpha * next + (1 - alpha) * prev;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  // ── All useState calls first ─────────────────────────────────────────────
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    try {
      const stored = safeStorage.local.getItem("niakofa_user");
      if (stored) return JSON.parse(stored) as User;
    } catch {
      return null;
    }
    return null;
  });

  // The account's saved language wins over whatever this device had.
  const languageUserId = currentUser?.id;
  useEffect(() => {
    if (!languageUserId) return;
    const atStart = safeStorage.local.getItem("niakofa_lang");
    let cancelled = false;
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    const token = getToken();
    fetch(`${base}/api/users/${languageUserId}/settings`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { preferred_language?: string } | null) => {
        const saved = data?.preferred_language;
        // A choice made while this was loading is newer than the saved one.
        if (cancelled || !saved || safeStorage.local.getItem("niakofa_lang") !== atStart) return;
        void i18n.changeLanguage(saved);
        safeStorage.local.setItem("niakofa_lang", saved);
      })
      .catch(reportClientSideEffectFailure("lib.AppContext.language"));
    return () => { cancelled = true; };
  }, [languageUserId]);

  // ── Nia kill-switch — single source of truth ─────────────────────────────
  // null = still loading (fail-closed: nothing shows until first poll resolves)
  // false = admin disabled (dormant orb shown; no chat, no draw, no workers)
  // true = active (full Nia experience)
  const [niaEnabled, setNiaEnabled] = useState<boolean | null>(null);

  // Map-screen bottom nav collapse state — see mapNavOpen doc on the context
  // type above. Defaults closed; BottomNav itself decides whether this even
  // applies (only meaningful on "/").
  const [mapNavOpen, setMapNavOpen] = useState(false);
  const [mapSettingsOpen, setMapSettingsOpen] = useState(false);

  const [location, setLocation] = useLocation();

  // Persist helper mode across page refreshes — read from the stored user object.
  // The startup token validation will refresh this from the server on mount.
  const [helperModeActive, setHelperModeActiveState] = useState<boolean>(() => {
    try {
      const stored = safeStorage.local.getItem("niakofa_user");
      if (stored) {
        const u = JSON.parse(stored) as { helper_mode_active?: boolean };
        return !!u.helper_mode_active;
      }
    } catch {
      return false;
    }
    return false;
  });

  // Start null — GPS or IP fallback populates this once the useEffect below runs.
  // Never hardcode a US default: a user in Lagos or London must not have their
  // location silently pinned to Fort Worth when GPS is unavailable.
  const [myLocation, setMyLocation] = useState<Location | null>(null);
  const [gratitudePrompt, setGratitudePrompt] = useState<{
    requestId: number;
    requestTitle: string;
    helperName: string;
  } | null>(null);
  // Persist active request across page refreshes (helper en-route should survive reload)
  const [activeRequestId, setActiveRequestIdState] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem("niakofa_active_request");
      return v ? parseInt(v, 10) || null : null;
    } catch { return null; }
  });
  const [userPlace, setUserPlace] = useState<UserPlace | null>(null);

  // ── All useRef calls ─────────────────────────────────────────────────────
  const locationRef = useRef<Location | null>(null);
  const prevBroadcastRef = useRef<Location | null>(null);
  const prevLocationRef = useRef<Location | null>(null);
  const smoothedRef = useRef<{ lat: number; lng: number } | null>(null);
  const notificationUserIdRef = useRef<number | null>(currentUser?.id ?? null);

  // ── Custom hooks ─────────────────────────────────────────────────────────
  const updateLocation = useUpdateUserLocation();
  const updateHelperMode = useUpdateHelperMode();

  // ── Offline-with-active-job confirmation (§11 item 2.7 remainder) ────────
  // Going offline while a claimed job is active used to happen silently from
  // every switch in the app, and the dock swap then hid the job's tab. The
  // guard lives HERE, in the one setter every switch calls, so no surface
  // can bypass it: turning OFF with an active job opens a confirmation that
  // names the job and says where to return to it. Turning ON never confirms.
  const [offlineConfirm, setOfflineConfirm] = useState<{ jobTitle: string | null } | null>(null);

  // ── Non-hook helper ──────────────────────────────────────────────────────
  // setHelperModeActive does an optimistic update so the UI responds instantly,
  // then rolls back to the previous server-confirmed state if the PATCH fails.
  // This closes the "helper mode disagreeing after refresh" bug: previously the
  // app updated localStorage immediately and silently swallowed the error, so
  // the device kept showing the wrong status until the next full page load.
  const setHelperModeActive = (active: boolean) => {
    if (!active && helperModeActive && activeRequestId != null) {
      if (offlineConfirm) return; // confirmation already open — never bypass it
      // Fetch the job's title so the confirmation can name it; the dialog
      // opens immediately with a generic label and updates when it lands.
      setOfflineConfirm({ jobTitle: null });
      const token = getToken();
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      fetch(`${base}/api/requests/${activeRequestId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((req: { title?: string } | null) => {
          const title = req?.title;
          if (title) {
            setOfflineConfirm((prev) => (prev ? { jobTitle: title } : prev));
          }
        })
        .catch(reportClientSideEffectFailure("lib.app-context.offline-confirm-title"));
      return;
    }
    applyHelperModeActive(active);
  };

  const applyHelperModeActive = (active: boolean) => {
    // Capture previous state BEFORE any optimistic update so we can roll back.
    const prevActive = helperModeActive;
    const prevUser = currentUser ? { ...currentUser } : null;

    // Optimistic: update UI + localStorage immediately for responsiveness.
    setHelperModeActiveState(active);
    setCurrentUser(u => {
      const updated = u ? { ...u, helper_mode_active: active } : u;
      if (updated) {
        safeStorage.local.setItem("niakofa_user", JSON.stringify(updated));
      }
      return updated;
    });

    if (currentUser) {
      updateHelperMode.mutate(
        { id: currentUser.id, data: { active } },
        {
          onSuccess: (fresh) => {
            // Sync from server truth so any server-side side-effects are reflected.
            if (fresh && typeof fresh.helper_mode_active === "boolean") {
              const serverActive = fresh.helper_mode_active;
              setHelperModeActiveState(serverActive);
              setCurrentUser(u => {
                const updated = u ? { ...u, helper_mode_active: serverActive } : u;
                if (updated) {
                  safeStorage.local.setItem("niakofa_user", JSON.stringify(updated));
                }
                return updated;
              });
            }
          },
          onError: (err) => {
            // Roll back optimistic update to the last server-confirmed state.
            setHelperModeActiveState(prevActive);
            if (prevUser) {
              setCurrentUser(prevUser);
              safeStorage.local.setItem("niakofa_user", JSON.stringify(prevUser));
            } else {
              setCurrentUser(u => {
                const rolled = u ? { ...u, helper_mode_active: prevActive } : u;
                if (rolled) {
                  safeStorage.local.setItem("niakofa_user", JSON.stringify(rolled));
                }
                return rolled;
              });
            }
            // Bug fixed: this used to always show "Server rejected the
            // change. Your status has been restored." — a generic message
            // that reads like a connectivity problem even when the real
            // reason is something actionable, like "you need to apply and
            // be approved as a helper first" (403 from PATCH
            // /users/:id/helper-mode). Surface the server's actual error
            // text when it sent one; fall back to the generic message only
            // when it didn't (e.g. a genuine network failure).
            const serverMessage =
              err && typeof err === "object" && "data" in err &&
              err.data && typeof err.data === "object" && "error" in err.data &&
              typeof (err.data as { error?: unknown }).error === "string"
                ? (err.data as { error: string }).error
                : null;
            toast({
              title: active ? "Couldn't go online" : "Couldn't go offline",
              description: serverMessage ?? "That didn't save — check your connection and try again.",
              variant: "destructive",
            });
          },
        }
      );
    }
  };

  // Wrapper that also persists to localStorage so active request survives refresh
  const setActiveRequestId = (id: number | null) => {
    setActiveRequestIdState(id);
    if (id == null) safeStorage.local.removeItem("niakofa_active_request");
    else safeStorage.local.setItem("niakofa_active_request", String(id));
  };

  // ── Logout ────────────────────────────────────────────────────────────────
  const logout = () => {
    clearToken();
    safeStorage.local.removeItem("niakofa_user");
    safeStorage.local.removeItem("niakofa_active_request");
    clearSessionLanguage();
    setCurrentUser(null);
    setActiveRequestIdState(null);
    wsUnregister();
    setLocation("/login");
  };

  // ── useWebSocket subscriptions ────────────────────────────────────────────
  // The server targets this completion prompt only to the requester.
  useWebSocket("new_gratitude_prompt", (event) => {
    const p = event.payload as {
      request_id: number;
      request_title: string;
      helper_name: string | null;
    };
    if (currentUser) {
      setGratitudePrompt({
        requestId: p.request_id,
        requestTitle: p.request_title,
        helperName: p.helper_name ?? "your helper",
      });
    }
  });

  // Private thank-you delivery is targeted server-side to the matched helper.
  useWebSocket("new_gratitude", (event) => {
    const payload = event.payload as { helper_id: number; message: string };
    if (currentUser?.id !== payload.helper_id) return;
    toast({ title: "Private thank-you received", description: payload.message });
  });

  // ── All useEffect calls last ──────────────────────────────────────────────

  // Notification caches contain private account data. Remove the prior
  // account's query (which also cancels any in-flight request) whenever auth
  // changes, including logout and direct account switches.
  useEffect(() => {
    const previousUserId = notificationUserIdRef.current;
    const nextUserId = currentUser?.id ?? null;
    if (previousUserId !== nextUserId && previousUserId != null) {
      queryClient.removeQueries({
        queryKey: ["niakofa-community-notifications", previousUserId],
        exact: true,
      });
    }
    notificationUserIdRef.current = nextUserId;
  }, [currentUser?.id, queryClient]);

  // Redirect to login if no user.
  // Excluded paths that handle their own auth or are public:
  //   /login   — already on the login page
  //   /admin   — AdminScreen has its own auth gate (shield + secret / is_admin check);
  //              sending it to /login first breaks that flow entirely
  //   /status    — public unauthenticated status page
  //   /bird-test — SankofaBird visual QA harness, intentionally public (dev tool)
  //   /impact    — public county-impact dashboard
  //   PUBLIC_PAGE_PATHS — signed-out public pages (/about, /terms, …);
  //              shared with App.tsx routing so the lists cannot drift
    const NO_REDIRECT_PATHS = [
  "/login",
  "/admin",
  "/admin/analytics",
  "/status",
  "/cancellation-terms",
  "/bird-test",
  "/impact",
  ...PUBLIC_PAGE_PATHS,
      ];
  useEffect(() => {
    const normalizedLocation = normalizePublicPathname(location);
    if (!currentUser && !NO_REDIRECT_PATHS.some(p => normalizedLocation === p || normalizedLocation.startsWith(p + "/"))) {
      setLocation("/login");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, location, setLocation]);

  // GPS watchPosition — high-accuracy continuous stream.
  // Falls back to IP geolocation (ipapi.co, 24h cache) when:
  //   • The browser has no GPS hardware at all
  //   • The user denies the permission prompt
  //   • watchPosition fires any error and we have no location yet
  // This ensures a user in Lagos, Nairobi, or London isn't silently placed at
  // Fort Worth when GPS is unavailable.
  // Battery scoping: only a helper who is online (helperModeActive) or has an
  // active claimed job (activeRequestId) needs continuous high-accuracy GPS.
  // A requester, or a helper just browsing with the toggle off, gets a much
  // cheaper low-frequency/foreground-only fix instead — same watchPosition
  // API, but enableHighAccuracy/maximumAge scale down, and the watch is torn
  // down entirely while the tab is hidden so it never runs in the background
  // for someone who doesn't need live tracking. This is the single flag check
  // the mode-switch battery fix calls for — no second binary, no new state.
  const isTrackingNeeded = helperModeActive || !!activeRequestId;

  useEffect(() => {
    // Spirals consume this same Map Locator stream. Clear the mirror when the
    // watcher is recreated so a stale fix cannot masquerade as a new session.
    publishMapLocation(null);

    // Shared IP fallback — called on any path that lacks a GPS fix
    const tryIpFallback = () => {
      if (locationRef.current) return; // GPS already gave us a fix — skip
      getIpLocation().then(loc => {
        if (!loc || locationRef.current) return; // double-check after async
        const ipLoc: Location = { lat: loc.lat, lng: loc.lng, source: "ip" };
        locationRef.current = ipLoc;
        publishMapLocation(ipLoc);
        setMyLocation(ipLoc);
      });
    };

    if (!navigator.geolocation) {
      tryIpFallback(); // no GPS hardware — fall back immediately
      return;
    }

    const onPosition = (pos: GeolocationPosition) => {
      const raw: Location = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading: pos.coords.heading,
        speed: pos.coords.speed,
        accuracy: pos.coords.accuracy,
      };

      // Compute derived heading if device doesn't provide one
      let heading = raw.heading;
      if ((heading == null || isNaN(heading)) && prevLocationRef.current) {
        const d = distanceMeters(prevLocationRef.current, raw);
        if (d > 3) {
          heading = calcHeading(prevLocationRef.current, raw);
        } else {
          heading = prevLocationRef.current.heading ?? null;
        }
      }

      // Smooth lat/lng with EMA to reduce GPS jitter
      const alpha = 0.4;
      const smoothed = smoothedRef.current
        ? {
            lat: emaSmooth(smoothedRef.current.lat, raw.lat, alpha),
            lng: emaSmooth(smoothedRef.current.lng, raw.lng, alpha),
          }
        : { lat: raw.lat, lng: raw.lng };
      smoothedRef.current = smoothed;

      const newLoc: Location = {
        lat: smoothed.lat,
        lng: smoothed.lng,
        heading,
        speed: raw.speed,
        accuracy: raw.accuracy,
        capturedAt: pos.timestamp || Date.now(),
        source: "gps",
      };

      prevLocationRef.current = raw;
      locationRef.current = newLoc;
      publishMapLocation(newLoc);
      setMyLocation(newLoc);
    };

    const onError = (_err: GeolocationPositionError) => {
      // Any GPS error (PERMISSION_DENIED, TIMEOUT, POSITION_UNAVAILABLE) →
      // fall back to IP if we haven't gotten a fix yet.
      tryIpFallback();
    };

    let watchId: number | null = null;

    const startWatch = () => {
      if (watchId != null) return;
      watchId = navigator.geolocation.watchPosition(onPosition, onError, {
        enableHighAccuracy: isTrackingNeeded,
        timeout: isTrackingNeeded ? 8000 : 15000,
        // Passive browsers/requesters accept a much staler fix (20s) — this
        // lets the browser skip a fresh GPS chip read far more often than the
        // 1s window a working helper needs for live navigation.
        maximumAge: isTrackingNeeded ? 1000 : 20000,
      });
    };

    const stopWatch = () => {
      if (watchId == null) return;
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    };

    startWatch();

    // Foreground-only for passive users: a requester or an off-duty helper
    // gets zero location tracking while the tab/app is backgrounded. Helpers
    // who are online or mid-job keep tracking in the background since a
    // dispatch or an in-progress delivery needs a live position.
    const onVisibilityChange = () => {
      if (isTrackingNeeded) return; // background tracking is legitimate here
      if (document.hidden) {
        stopWatch();
      } else {
        startWatch();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopWatch();
    };
  }, [isTrackingNeeded]);

  // Smart GPS broadcast loop
  useEffect(() => {
    if (!currentUser) return;

    const interval = activeRequestId ? 2000 : helperModeActive ? 15000 : 30000;
    const MOVEMENT_THRESHOLD_M = activeRequestId ? 2 : helperModeActive ? 3 : 10;
    const HEARTBEAT_MS = 60_000;
    let lastBroadcastAt = 0;

    const broadcast = (loc: Location) => {
      if (loc.source !== "gps") return;
      const now = Date.now();
      const prev = prevBroadcastRef.current;
      const movedEnough = !prev || distanceMeters(prev, loc) >= MOVEMENT_THRESHOLD_M;
      const heartbeatDue = now - lastBroadcastAt >= HEARTBEAT_MS;
      if (!movedEnough && !heartbeatDue) return;

      prevBroadcastRef.current = loc;
      lastBroadcastAt = now;
      updateLocation.mutate({
        id: currentUser.id,
        data: {
          lat: loc.lat,
          lng: loc.lng,
          heading: loc.heading ?? null,
          speed: loc.speed ?? null,
        },
      }, {
        onSuccess: (fresh) => {
          // Location PATCH is also a county switch. Replace the stored user
          // and discard county-derived query caches so pool/civic/map surfaces
          // cannot render data from the county just left.
          if (!fresh) return;
          setCurrentUser(previous => {
            const changedCounty = previous?.community_id !== fresh.community_id;
            if (changedCounty) void queryClient.invalidateQueries();
            safeStorage.local.setItem("niakofa_user", JSON.stringify(fresh));
            return fresh;
          });
        },
      });
    };

    const id = setInterval(() => {
      const loc = locationRef.current;
      if (!loc || loc.source !== "gps") return;

      // watchPosition may not emit a new sample while a device is stationary.
      // Take a fresh foreground fix for the ten-minute server presence window
      // instead of re-stamping an old coordinate as live.
      const heartbeatDue = Date.now() - lastBroadcastAt >= HEARTBEAT_MS;
      if (heartbeatDue && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (position) => broadcast({
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            heading: position.coords.heading,
            speed: position.coords.speed,
            accuracy: position.coords.accuracy,
            capturedAt: position.timestamp || Date.now(),
            source: "gps",
          }),
          () => undefined,
          { enableHighAccuracy: activeRequestId != null || helperModeActive, maximumAge: 5_000, timeout: 10_000 },
        );
        return;
      }

      broadcast(loc);
    }, interval);

    return () => clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, helperModeActive, activeRequestId, queryClient, updateLocation]);

  // Start the shared WS singleton and register/unregister as the user changes.
  // This effect is LAST so it never disturbs the hook order above.
  useEffect(() => {
    wsStart();
    if (currentUser) {
      wsRegister(currentUser.id);
    } else {
      wsUnregister();
    }
  }, [currentUser]);

  // Startup token validation — runs once on mount.
  // Without this, a user whose JWT has expired appears "logged in" (the stored
  // niakofa_user is still in localStorage) but every API call returns 401,
  // creating a confusing stuck state where the app renders their profile but
  // nothing works. This effect validates the stored token against the server
  // and either refreshes stale user data or cleanly redirects to login.
  //
  // Race-safety: we capture the userId and token at the start of the effect, then
  // confirm they still match what's in localStorage *before* applying the server
  // response. If the user logs out (or logs in as a different account) before the
  // fetch resolves, `active` is false and we discard the stale response entirely.
  //
  // MUST be declared LAST so it never affects the hook order above.
  useEffect(() => {
    let active = true; // flipped to false in the cleanup to cancel late responses

    const token = getToken();
    let storedId: number | null = null;
    try {
      const j = localStorage.getItem("niakofa_user");
      storedId = j ? ((JSON.parse(j) as { id?: number }).id ?? null) : null;
    } catch { storedId = null; }
    if (!token || !storedId) return;

    const capturedId = storedId; // stable reference for the async callback

    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    fetch(`${base}/api/users/${capturedId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async r => {
        if (!active) return; // component unmounted or auth changed — discard

        // Verify the session hasn't changed while the request was in-flight.
        // (User logged out → localStorage cleared; or logged in as someone else.)
        let currentStoredId: number | null = null;
        try {
          const j2 = safeStorage.local.getItem("niakofa_user");
          currentStoredId = j2 ? ((JSON.parse(j2) as { id?: number }).id ?? null) : null;
        } catch {
          currentStoredId = null;
        }
        if (currentStoredId !== capturedId) return; // stale — a different session is now active

        if (r.status === 401 || r.status === 403) {
          // Token expired or revoked — wipe stored session and show a clear message
          clearToken();
          safeStorage.local.removeItem("niakofa_user");
          clearSessionLanguage();
          setCurrentUser(null);
          safeStorage.session.setItem("niakofa_session_expired", "1");
          return;
        }
        if (r.ok) {
          // Refresh with latest server data so the app always reflects current
          // approval_status, helper_status, is_admin, trust_score, etc.
          const fresh = await r.json() as User;
          if (!active) return; // raced between r.ok check and json() parsing
          safeStorage.local.setItem("niakofa_user", JSON.stringify(fresh));
          setCurrentUser(fresh);
          // Sync helper mode from server truth (handles the "refresh loses helper mode" bug)
          if (typeof fresh.helper_mode_active === "boolean") {
            setHelperModeActiveState(fresh.helper_mode_active);
          }

          // ── Active-request staleness check ────────────────────────────────
          // The stored activeRequestId persists across page reloads so a helper
          // en-route survives a refresh. But if the request was completed,
          // cancelled, or reassigned while the app was closed, we'd show a
          // ghost job forever. Verify the request is still live.
          const storedReqId = (() => {
            try {
              const v = localStorage.getItem("niakofa_active_request");
              return v ? parseInt(v, 10) || null : null;
            } catch { return null; }
          })();
          if (storedReqId && active) {
            fetch(`${base}/api/requests/${storedReqId}`, {
              headers: { Authorization: `Bearer ${token}` },
            })
              .then(async rq => {
                if (!active) return;
                if (!rq.ok) {
                  // 404 or 403 — request gone or inaccessible; clear the ghost.
                  setActiveRequestIdState(null);
                  safeStorage.local.removeItem("niakofa_active_request");
                  toast({
                    title: "Active job cleared",
                    description: "Your previous job is no longer available — it may have been cancelled or reassigned.",
                  });
                  return;
                }
                const req = await rq.json() as { status?: string };
                if (!active) return;
                const terminal = req.status === "completed" || req.status === "cancelled";
                if (terminal) {
                  setActiveRequestIdState(null);
                  safeStorage.local.removeItem("niakofa_active_request");
                  toast({
                    title: req.status === "completed" ? "Job completed ✓" : "Job was cancelled",
                    description: req.status === "completed"
                      ? "Your previous job has been marked complete."
                      : "Your previous job was cancelled while you were away.",
                  });
                }
              })
              .catch(reportClientSideEffectFailure("lib.app-context.sync-user-id"));
          }
        }
      })
      .catch(reportClientSideEffectFailure("lib.app-context.refresh-user"));

    return () => { active = false; };
  }, []);  

  // ── Nia kill-switch: poll + WS (single source of truth) ─────────────────
  // All components that need niaEnabled must read it from context — never
  // duplicate this poll/WS logic elsewhere (e.g. in a local component state).
  useEffect(() => {
    let cancelled = false;
    async function checkNiaStatus() {
      try {
        const res = await fetch("/api/admin/nia-status");
        if (res.ok && !cancelled) {
          const data = await res.json() as { enabled: boolean };
          setNiaEnabled(data.enabled);
        }
      } catch { /* network error — keep existing state, never flip to a guess */ }
    }
    checkNiaStatus();
    const interval = setInterval(checkNiaStatus, 60_000);
    return () => { cancelled = true; clearInterval(interval); };
  }, []);

  // WS instant path — admin toggle fires a nia_status broadcast so the UI
  // responds within milliseconds rather than waiting up to 60s for the poll.
  useEffect(() => {
    const unsub = wsSubscribe((event) => {
      if (
        event.type === ("nia_status" as WsEventType) &&
        typeof (event.payload as Record<string, unknown>)?.enabled === "boolean"
      ) {
        setNiaEnabled((event.payload as { enabled: boolean }).enabled);
      }
    });
    return unsub;
  }, []);

  // ── WS: live active-request clearing ─────────────────────────────────────
  // When the server broadcasts REQUEST_COMPLETED or REQUEST_CANCELLED while
  // the app is open, clear activeRequestId immediately so the UI never shows
  // a stale "ghost job" — no reload required.
  //
  // This complements the startup staleness check (above) which handles the
  // case where the request changed while the app was closed.  Together they
  // guarantee the device and server are always in agreement.
  useEffect(() => {
    const unsub = wsSubscribe((event) => {
      if (
        event.type !== "REQUEST_COMPLETED" &&
        event.type !== "REQUEST_CANCELLED"
      ) return;

      const payload = event.payload as { id?: number; request_id?: number } | null;
      const eventRequestId = payload?.id ?? payload?.request_id ?? null;
      if (eventRequestId == null) return;

      // Only clear if it matches the request this device currently has active.
      setActiveRequestIdState(prevId => {
        if (prevId !== eventRequestId) return prevId;
        safeStorage.local.removeItem("niakofa_active_request");
        toast({
          title: event.type === "REQUEST_COMPLETED" ? "Job completed ✓" : "Job was cancelled",
          description: event.type === "REQUEST_COMPLETED"
            ? "This request has been marked complete."
            : "This request was cancelled.",
        });
        return null;
      });
    });
    return unsub;
  }, []); // activeRequestIdState read via setState callback — no dep needed

  return (
    <AppContext.Provider value={{
      currentUser,
      setCurrentUser,
      helperModeActive,
      setHelperModeActive,
      myLocation,
      activeRequestId,
      setActiveRequestId: setActiveRequestId,
      userPlace,
      setUserPlace,
      logout,
      niaEnabled,
      mapNavOpen,
      setMapNavOpen,
      mapSettingsOpen,
      setMapSettingsOpen,
    }}>
      {children}
      <GratitudeModal
        prompt={gratitudePrompt}
        onClose={() => setGratitudePrompt(null)}
      />
      {offlineConfirm && (
        <div
          className="fixed inset-0 flex items-end sm:items-center justify-center p-4"
          style={{ zIndex: Z_MODAL }}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="offline-confirm-title"
          aria-describedby="offline-confirm-body"
        >
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setOfflineConfirm(null)} />
          <div className="relative bg-card border border-border rounded-3xl w-full max-w-sm shadow-xl overflow-hidden">
            <div className="p-5 space-y-3">
              <div id="offline-confirm-title" className="font-black text-lg">
                Go offline and rest?
              </div>
              <p id="offline-confirm-body" className="text-sm text-muted-foreground leading-relaxed">
                You&apos;re in the middle of{" "}
                <span className="font-bold text-foreground">
                  {offlineConfirm.jobTitle ?? "an active job"}
                </span>
                . Going offline will not cancel it — the job stays yours, and
                neighbors just won&apos;t see you as available for new requests.
                You can return to it from Helping or the banner on the map.
              </p>
              <button
                onClick={() => setOfflineConfirm(null)}
                className="w-full min-h-11 rounded-2xl bg-primary text-primary-foreground font-bold active:scale-95 transition-all"
                style={{ touchAction: "manipulation" }}
              >
                Stay online
              </button>
              <button
                onClick={() => {
                  setOfflineConfirm(null);
                  applyHelperModeActive(false);
                }}
                className="w-full min-h-11 rounded-2xl border border-border font-bold active:scale-95 transition-all"
                style={{ touchAction: "manipulation" }}
              >
                Rest — go offline
              </button>
            </div>
          </div>
        </div>
      )}
    </AppContext.Provider>
  );
}

export function useAppContext() {
  const context = useContext(AppContext);
  if (!context) throw new Error("useAppContext must be used within an AppProvider");
  return context;
}
