import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, Camera, ChevronLeft, ChevronRight, Circle, Flashlight, ImagePlus, Loader2, Captions, Plus, ShieldCheck, Scissors, SwitchCamera, Trash2, Type, Video, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { initialStudioState, studioReducer } from "./studio-machine";
import { formatClock, itemFromFile, trimmedItem, untrimmedItem } from "./studio-media";
import { DescribePanel } from "./DescribePanel";
import { TrimPanel } from "./TrimPanel";
import { missingAltIds, momentAccessibilityIssues } from "./studio-accessibility";
import { momentStudioAccessibilityFromItems, parseMomentStudioTags, validateMomentStudioWebVtt } from "../community/moment-studio-accessibility";
import type { MomentStudioAccessibilityDraft } from "../community/moment-studio-accessibility";
import {
  CAMERA_CLIP_MAX_MS, MOMENT_TOTAL_MAX_MS, STUDIO_MAX_ITEMS, canAddItem, destinationAvailability, needsFamilyOriginalOffer,
  remainingCaptureMs, totalVideoMs, type StudioDestination, type StudioItem,
} from "./studio-policy";
import { publishStudioItemAsExchangeSpark, publishStudioItemsAsMoment, saveStudioOriginalsToFamily, type StudioScope } from "./studio-publishers";
import { useCaptureSession } from "./use-capture-session";
import type { ExchangeListing } from "@/lib/community-exchange-types";
import { newStudioPublishId, studioFileFingerprint } from "../community/story-studio-draft";
import { storiesClient } from "../family/stories-client";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { k, useBasics } from "@/lib/basics";
import "./media-studio.css";

export type MediaStudioResult =
  | { kind: "moment"; storyId: number }
  | { kind: "exchange_spark"; status: "published" | "pending" }
  | { kind: "family_story" };

export type MediaStudioProps = {
  open: boolean;
  scope: StudioScope;
  onClose: () => void;
  onPublished: (result: MediaStudioResult) => void;
  /** Receives CameraClipReelPendingError (and any other error the host wants to own). Return true if handled. */
  onPublishError?: (error: unknown) => boolean;
  exchangeListingId?: number | null;
  exchangeListings?: ExchangeListing[];
  onExchangeListingChange?: (listingId: string) => void;
  onExchangeDraftChange?: (draft: { id: number; listingId: string; fingerprint: string } | null) => void;
  familySpaceId?: number | null;
  onFamilySpaceChange?: (familySpaceId: number | null) => void;
  responseToStoryId?: number | null;
  challengeKey?: string | null;
  initialClientPublishId?: string;
  /** Files recovered from a saved draft; opens straight into review. */
  initialFiles?: File[];
  initialCaption?: string;
  initialMomentAccessibility?: MomentStudioAccessibilityDraft;
  /** Called (debounced by the host) so the existing draft store can persist the working set. */
  onWorkingSetChange?: (items: StudioItem[], caption: string, accessibility: MomentStudioAccessibilityDraft) => void;
};

function useObjectUrls(items: StudioItem[]) {
  const cache = useRef(new Map<string, string>());
  useEffect(() => {
    const live = new Set(items.map((item) => item.id));
    cache.current.forEach((url, id) => { if (!live.has(id)) { URL.revokeObjectURL(url); cache.current.delete(id); } });
  }, [items]);
  useEffect(() => () => { cache.current.forEach((url) => URL.revokeObjectURL(url)); cache.current.clear(); }, []);
  return useCallback((item: StudioItem) => {
    let url = cache.current.get(item.id);
    if (!url) { url = URL.createObjectURL(item.file); cache.current.set(item.id, url); }
    return url;
  }, []);
}

const DEST_LABEL: Record<StudioDestination, string> = { moment: "Moment", exchange_spark: "Exchange Spark", family_story: "Family original" };

export function MediaStudio(props: MediaStudioProps) {
  const { open, scope, onClose, onPublished } = props;
  const tx = useBasics();
  const ui = (source: string, values?: Record<string, string | number>) => {
    if (scope.hubId === null) return tx(k(source), values);
    return Object.entries(values ?? {}).reduce(
      (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
      source,
    );
  };
  const destinationLabel = (destination: StudioDestination) => ui(DEST_LABEL[destination]);
  const reduce = useReducedMotion();
  const [state, dispatch] = useReducer(studioReducer, undefined, () => initialStudioState());
  const capture = useCaptureSession();
  const urlFor = useObjectUrls(state.items);
  const galleryRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const archiveIdRef = useRef(`studio-${Date.now().toString(36)}`);
  const [captureKind, setCaptureKind] = useState<"video" | "photo">("video");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [adding, setAdding] = useState(false);
  const [trimming, setTrimming] = useState(false);
  const [describing, setDescribing] = useState(false);
  const stageVideoRef = useRef<HTMLVideoElement | null>(null);
  const [workingSetReady, setWorkingSetReady] = useState(false);
  const [selectedListingId, setSelectedListingId] = useState(() => props.exchangeListingId ? String(props.exchangeListingId) : "");
  const [familySpaces, setFamilySpaces] = useState<Array<{ id: number; name: string }>>([]);
  const [familySpacesError, setFamilySpacesError] = useState("");
  const [familySpacesLoading, setFamilySpacesLoading] = useState(false);
  const publishIdRef = useRef(props.initialClientPublishId ?? newStudioPublishId());
  const publishSignatureRef = useRef("");

  // The trim panel belongs to one item in the review step; any change of selection or step closes it.
  useEffect(() => { setTrimming(false); }, [state.activeId, state.mode]);

  const active = state.items.find((item) => item.id === state.activeId) ?? state.items[state.items.length - 1] ?? null;
  const usedMs = totalVideoMs(state.items);
  const budgetMs = remainingCaptureMs(state.items);
  const availability = useMemo(() => destinationAvailability(state.items, {
    // "Has a listing to choose from": the picker only appears once Exchange Spark is selected, so the choice itself must not gate the button.
    hasExchangeListing: Boolean(selectedListingId || props.exchangeListingId || props.exchangeListings?.length), hasFamilySpace: Boolean(props.familySpaceId || familySpaces.length),
  }), [state.items, selectedListingId, props.exchangeListingId, props.exchangeListings?.length, props.familySpaceId, familySpaces.length]);
  const altRequired = state.destination === "moment" && state.items.length > 0;
  const a11yIssues = useMemo(
    () => (altRequired ? momentAccessibilityIssues(state.items, (vtt, ms) => validateMomentStudioWebVtt(vtt, ms)) : []),
    [altRequired, state.items],
  );
  const accessibilityIssueText = (issue: (typeof a11yIssues)[number]) => {
    const values = { ...issue.values };
    if (typeof values.problem === "string") values.problem = ui(values.problem);
    return ui(issue.message, values);
  };
  const progressLabel = (label: string) => {
    const retry = /^Retrying upload \((\d+) of (\d+)\)…$/.exec(label);
    return retry
      ? ui("Retrying upload ({{attempt}} of {{maximum}})…", { attempt: Number(retry[1]), maximum: Number(retry[2]) })
      : ui(label);
  };
  const missingAlt = useMemo(() => (altRequired ? missingAltIds(state.items) : new Set<string>()), [altRequired, state.items]);
  const tagsProblem = useMemo(() => {
    if (state.destination !== "moment" || !state.tagsInput.trim()) return "";
    try { parseMomentStudioTags(state.tagsInput); return ""; } catch (reason) { return reason instanceof Error ? reason.message : "Check your tags."; }
  }, [state.destination, state.tagsInput]);
  const offerFamily = needsFamilyOriginalOffer(state.items) && availability.family_story.ok;

  // Open: recover files straight into review, otherwise straight into the live camera.
  useEffect(() => {
    if (!open) return;
    setWorkingSetReady(false);
    dispatch({ type: "reset" });
    setSelectedListingId(props.exchangeListingId ? String(props.exchangeListingId) : "");
    publishIdRef.current = props.initialClientPublishId ?? newStudioPublishId();
    publishSignatureRef.current = "";
    archiveIdRef.current = `studio-${Date.now().toString(36)}`;
    setFamilySpacesError("");
    setFamilySpacesLoading(true);
    const initialAccessibility = props.initialMomentAccessibility;
    dispatch({ type: "tags", value: initialAccessibility?.momentTagsInput ?? "" });
    let active = true;
    void storiesClient.mine().then(({ families }) => {
      if (active) setFamilySpaces(families.filter((family) => family.status === "active"
        && ["owner", "curator", "contributor"].includes(family.my_role)));
    }).catch((reason: unknown) => {
      if (active) setFamilySpacesError(reason instanceof Error ? reason.message : "Family Spaces could not be loaded.");
    }).finally(() => { if (active) setFamilySpacesLoading(false); });
    const files = props.initialFiles ?? [];
    if (files.length || props.initialCaption) {
      void Promise.all(files.map((file) => itemFromFile(file, "gallery"))).then((items) => {
        dispatch({ type: "add", items, goReview: true });
        if (props.initialCaption) dispatch({ type: "caption", caption: props.initialCaption });
        items.forEach((item, index) => {
          const altText = initialAccessibility?.momentAltTexts[index];
          const captionsVtt = initialAccessibility?.momentCaptionsVtt[index];
          if (altText) dispatch({ type: "alt", id: item.id, text: altText });
          if (captionsVtt) dispatch({ type: "captions", id: item.id, vtt: captionsVtt });
        });
        setWorkingSetReady(true);
      }).catch((reason: unknown) => {
        if (active) dispatch({ type: "selectionError", message: reason instanceof Error ? reason.message : "Saved media could not be opened. Choose the original file again." });
      });
    } else {
      setWorkingSetReady(true);
      void capture.start();
    }
    return () => { active = false; abortRef.current?.abort(); capture.release(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!workingSetReady) return;
    const signature = JSON.stringify({
      items: state.items.map((item) => studioFileFingerprint(item.file)),
      caption: state.caption.trim(),
      tagsInput: state.tagsInput,
      accessibility: state.items.map(({ altText, captionsVtt }) => [altText ?? "", captionsVtt ?? ""]),
      destination: state.destination,
      listingId: selectedListingId,
    });
    if (!publishSignatureRef.current) publishSignatureRef.current = signature;
    else if (publishSignatureRef.current !== signature) {
      publishSignatureRef.current = signature;
      publishIdRef.current = newStudioPublishId();
    }
  }, [workingSetReady, state.items, state.caption, state.tagsInput, state.destination, selectedListingId]);

  // Camera follows the mode: warm-suspend in review, instant resume in capture.
  useEffect(() => {
    if (!open) return;
    if (state.mode === "capture") void capture.start();
    else capture.suspend();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.mode, open]);

  useEffect(() => {
    if (!workingSetReady) return;
    props.onWorkingSetChange?.(state.items, state.caption, momentStudioAccessibilityFromItems(state.items, state.tagsInput));
  }, [state.items, state.caption, state.tagsInput, workingSetReady]); // eslint-disable-line react-hooks/exhaustive-deps

  const back = useCallback(() => {
    if (state.mode === "publishing") { abortRef.current?.abort(); dispatch({ type: "fail", message: "Upload cancelled. Nothing was posted." }); return; }
    if (state.mode === "publish") { dispatch({ type: "mode", mode: "review" }); return; }
    if (state.mode === "review") { dispatch({ type: "mode", mode: "capture" }); return; }
    if (state.items.length || state.caption.trim()) { setConfirmDiscard(true); return; }
    onClose();
  }, [onClose, state.items.length, state.caption, state.mode]);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement;
    dialogRef.current?.focus();
    return () => { if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus(); };
  }, [open]);

  useEffect(() => {
    if (open && state.mode === "review" && !state.items.length) textRef.current?.focus();
  }, [open, state.mode, state.items.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (confirmDiscard) setConfirmDiscard(false);
        else if (describing) setDescribing(false);
        else if (trimming) setTrimming(false);
        else back();
      }
      if (event.key !== "Tab") return;
      const root = confirmDiscard ? dialogRef.current?.querySelector<HTMLElement>('[role="alertdialog"]') : dialogRef.current;
      const controls = Array.from(root?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled])') ?? [])
        .filter((element) => element.getClientRects().length > 0);
      if (!controls.length) return;
      const index = controls.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey && index <= 0) { event.preventDefault(); controls[controls.length - 1]?.focus(); }
      else if (!event.shiftKey && (index === -1 || index === controls.length - 1)) { event.preventDefault(); controls[0]?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, back, confirmDiscard, describing, trimming]);

  const addFiles = async (files: File[], source: StudioItem["source"], measuredMs?: number) => {
    setAdding(true);
    try {
      const items = await Promise.all(files.slice(0, STUDIO_MAX_ITEMS - state.items.length).map((file) => itemFromFile(file, source, measuredMs)));
      // Photos and library picks go to review; chained camera clips stay on the live camera.
      dispatch({ type: "add", items, goReview: source === "gallery" || items.some((item) => item.kind === "photo") });
      setWorkingSetReady(true);
    } catch (reason) {
      dispatch({ type: "selectionError", message: reason instanceof Error ? reason.message : "This file could not be opened. Choose the original photo or video." });
    } finally { setAdding(false); }
  };

  const onShutter = async () => {
    if (!canAddItem(state.items)) { dispatch({ type: "mode", mode: "review" }); return; }
    if (captureKind === "photo") {
      const file = await capture.capturePhoto();
      if (file) await addFiles([file], "camera");
      return;
    }
    if (capture.status === "recording") { capture.stopClip(); return; }
    if (budgetMs < 1000) { dispatch({ type: "mode", mode: "review" }); return; }
    const startedAt = Date.now();
    const file = await capture.recordClip(budgetMs);
    if (file) await addFiles([file], "camera", Math.min(CAMERA_CLIP_MAX_MS, Date.now() - startedAt));
  };

  const publish = async () => {
    const check = availability[state.destination];
    const textOnly = state.destination === "moment" && state.items.length === 0 && state.caption.trim();
    if (!check.ok && !textOnly) { dispatch({ type: "fail", message: check.reason ?? "This destination is not available." }); return; }
    if ((state.destination === "family_story" || (state.destination === "moment" && state.saveOriginalPrivately))
      && !props.familySpaceId) {
      dispatch({ type: "fail", message: "Choose a writable Family Space before saving private originals." });
      return;
    }
    if (props.responseToStoryId && (state.destination !== "moment" || scope.audience !== "community"
      || !state.items.length || state.items.some((item) => item.kind !== "video"))) {
      dispatch({ type: "fail", message: "Video responses need one or more video clips shared with your Community as a Moment." });
      return;
    }
    const chosenListingId = Number(selectedListingId);
    const hasChosenListing = Number.isSafeInteger(chosenListingId) && chosenListingId > 0;
    if (state.destination === "exchange_spark" && !hasChosenListing) {
      dispatch({ type: "fail", message: "Choose which Exchange listing this Spark belongs to." });
      return;
    }
    if (state.destination === "moment" && (a11yIssues.length || tagsProblem)) {
      dispatch({ type: "fail", message: a11yIssues[0] ? accessibilityIssueText(a11yIssues[0]) : ui(tagsProblem) });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    dispatch({ type: "mode", mode: "publishing" });
    const onProgress = (label: string, percent: number) => dispatch({ type: "progress", label, percent });
    try {
      // Optional separate private copy of the ORIGINAL files, saved first so a later cut-down can never lose them.
      if (state.saveOriginalPrivately && state.destination === "moment" && props.familySpaceId) {
        await saveStudioOriginalsToFamily({ familyId: props.familySpaceId, archiveId: archiveIdRef.current, caption: state.caption, items: state.items, signal: controller.signal, onProgress });
      }
      const listingId = chosenListingId;
      if (state.destination === "exchange_spark") {
        const status = await publishStudioItemAsExchangeSpark({
          scope, listingId, item: state.items[0], caption: state.caption, signal: controller.signal, onProgress,
          onDraftChange: (draft) => props.onExchangeDraftChange?.(draft),
        });
        onPublished({ kind: "exchange_spark", status });
      } else if (state.destination === "family_story" && props.familySpaceId) {
        await saveStudioOriginalsToFamily({ familyId: props.familySpaceId, archiveId: archiveIdRef.current, caption: state.caption, items: state.items, signal: controller.signal, onProgress });
        onPublished({ kind: "family_story" });
      } else {
        const storyId = await publishStudioItemsAsMoment({
          scope, items: state.items, caption: state.caption, clientPublishId: publishIdRef.current,
          responseToStoryId: props.responseToStoryId, challengeKey: props.challengeKey, tagsInput: state.tagsInput, signal: controller.signal, onProgress,
        });
        onPublished({ kind: "moment", storyId });
      }
    } catch (reason) {
      if (props.onPublishError?.(reason)) return;
      dispatch({ type: "fail", message: reason instanceof Error && reason.name === "AbortError" ? "Upload cancelled. Nothing was posted." : reason instanceof Error ? reason.message : "Could not publish. Your work is saved here — try again." });
    }
  };

  if (!open) return null;
  const spring = reduce ? { duration: 0 } : { type: "spring" as const, stiffness: 380, damping: 36 };
  const fade = reduce ? { duration: 0 } : { duration: 0.18 };
  const mirrored = capture.facing === "user";
  const recording = capture.status === "recording";
  const secondsLeft = Math.max(0, Math.ceil((budgetMs - 500 - capture.elapsedMs) / 1000));
  const clipPct = Math.min(100, (capture.elapsedMs / Math.max(1, budgetMs)) * 100);

  return createPortal(
    <div ref={dialogRef} tabIndex={-1} className="nk-studio" role="dialog" aria-modal="true" aria-label={ui("Media Studio")} data-mode={state.mode} data-testid="media-studio">
      {/* Layer 0: the live camera stays mounted for the whole session; every other layer slides over it. */}
      <video ref={capture.videoRef} className={`nk-studio__camera${mirrored ? " is-mirrored" : ""}`} muted playsInline aria-hidden="true" />
      {capture.status === "starting" && state.mode === "capture" && <div className="nk-studio__center" role="status"><Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" /><span>{ui("Starting camera…")}</span></div>}
      {capture.status === "error" && state.mode === "capture" && (
        <div className="nk-studio__center nk-studio__center--card" role="alert">
          <p>{ui(capture.error)}</p>
          <div className="nk-studio__row"><button type="button" className="nk-studio__pill" onClick={() => void capture.start()}>{ui("Try again")}</button><button type="button" className="nk-studio__pill" onClick={() => galleryRef.current?.click()}>{ui("Choose from library")}</button></div>
        </div>
      )}

      <input ref={galleryRef} type="file" multiple className="sr-only" aria-label={ui("Choose photos or videos")}
        accept={props.responseToStoryId ? "video/mp4,video/webm" : "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm"}
        onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) void addFiles(files, "gallery"); }} />

      {/* Layer 1: capture controls */}
      <AnimatePresence>
        {state.mode === "capture" && (
          <motion.div key="capture" className="nk-studio__layer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={fade}>
            <div className="nk-studio__budget" aria-hidden="true">
              {state.items.map((item) => <span key={item.id} className="nk-studio__budget-seg" style={{ flexGrow: Math.max(1, item.durationMs ?? 2000) }} />)}
              {recording && <span className="nk-studio__budget-seg is-live" style={{ flexGrow: Math.max(1, capture.elapsedMs) }} />}
              <span className="nk-studio__budget-rest" style={{ flexGrow: Math.max(1, MOMENT_TOTAL_MAX_MS - usedMs - (recording ? capture.elapsedMs : 0)) }} />
            </div>
            {recording && secondsLeft <= 10 && <span className="pointer-events-none absolute inset-0 grid place-items-center text-8xl font-bold text-white drop-shadow-lg" role="timer" aria-label={ui("{{count}} seconds left", { count: secondsLeft })} data-testid="status-studio-clip-countdown">{secondsLeft}</span>}
            <header className="nk-studio__top">
              <button type="button" className="nk-studio__icon" onClick={back} aria-label={ui("Close Studio")}><X className="h-5 w-5" /></button>
              {recording ? <span className="nk-studio__rec" role="timer" aria-live="off"><Circle className="h-2.5 w-2.5 fill-current" /> {formatClock(capture.elapsedMs)} / {formatClock(budgetMs)}</span>
                : <span className="nk-studio__hint">{state.items.length ? ui("{{count}} added · {{used}} of {{total}}", { count: state.items.length, used: formatClock(usedMs), total: formatClock(MOMENT_TOTAL_MAX_MS) }) : ui("Spark Studio")}</span>}
              <div className="nk-studio__row">
                {capture.torchSupported && <button type="button" className="nk-studio__icon" onClick={() => void capture.toggleTorch()} aria-pressed={capture.torchOn} aria-label={ui("Toggle light")}><Flashlight className="h-5 w-5" /></button>}
                {capture.canFlip && !recording && <button type="button" className="nk-studio__icon" onClick={() => void capture.flip()} aria-label={ui("Flip camera")}><SwitchCamera className="h-5 w-5" /></button>}
              </div>
            </header>
            {!capture.micAvailable && capture.status === "live" && <p className="nk-studio__notice" role="status">{ui("Microphone is off — clips will have no sound.")}</p>}
            {state.error && <p className="nk-studio__notice" role="alert">{ui(state.error)}</p>}
            <div className="nk-studio__bottom">
              {!recording && (
                <div className="nk-studio__modes" role="radiogroup" aria-label={ui("Capture mode")}>
                  <button type="button" role="radio" aria-checked={captureKind === "video"} className={captureKind === "video" ? "is-on" : ""} onClick={() => setCaptureKind("video")}><Video className="h-4 w-4" /> {ui("Video")}</button>
                  <button type="button" role="radio" aria-checked={captureKind === "photo"} className={captureKind === "photo" ? "is-on" : ""} onClick={() => setCaptureKind("photo")}><Camera className="h-4 w-4" /> {ui("Photo")}</button>
                  {!props.responseToStoryId && <button type="button" onClick={() => dispatch({ type: "text" })}><Type className="h-4 w-4" /> {ui("Text")}</button>}
                </div>
              )}
              <div className="nk-studio__controls">
                <button type="button" className="nk-studio__side" onClick={() => galleryRef.current?.click()} disabled={recording || !canAddItem(state.items)} aria-label={ui("Choose from library")}><ImagePlus className="h-6 w-6" /></button>
                <button type="button" className={`nk-studio__shutter${recording ? " is-recording" : ""}${captureKind === "photo" ? " is-photo" : ""}`} onClick={() => void onShutter()}
                  disabled={capture.status !== "live" && !recording} aria-label={ui(captureKind === "photo" ? "Take photo" : recording ? "Stop recording" : "Start recording")}>
                  {recording && <svg className="nk-studio__ring" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" pathLength="100" strokeDasharray={`${clipPct} 100`} /></svg>}
                  <span />
                </button>
                <button type="button" className="nk-studio__side nk-studio__next" disabled={recording || (!state.items.length)} onClick={() => dispatch({ type: "mode", mode: "review" })} aria-label={ui("Next, review {{count}} items", { count: state.items.length })}>
                  {state.items[state.items.length - 1] ? <>{state.items[state.items.length - 1].kind === "photo"
                    ? <img src={urlFor(state.items[state.items.length - 1])} alt="" /> : <video src={urlFor(state.items[state.items.length - 1])} muted playsInline preload="metadata" />}<b>{state.items.length}</b></> : <ChevronRight className="h-6 w-6" />}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Layer 2: review/edit — the same surface, slides up over the (paused) camera */}
      <AnimatePresence>
        {(state.mode === "review" || state.mode === "publish" || state.mode === "publishing") && (
          <motion.div key="review" className="nk-studio__layer nk-studio__review" initial={{ opacity: 0, scale: 0.985 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.985 }} transition={spring}>
            <div className="nk-studio__stage">
              {active ? (active.kind === "photo"
                ? <img key={active.id} src={urlFor(active)} alt={ui("Selected photo")} />
                : <video key={active.id} ref={stageVideoRef} src={urlFor(active)} autoPlay={!trimming} loop playsInline muted controls={false} aria-label={ui("Selected video")} />)
                : <textarea ref={textRef} className="nk-studio__textcard" value={state.caption} onChange={(e) => dispatch({ type: "caption", caption: e.target.value })} placeholder={ui("Write something…")} aria-label={ui("Write your Moment")} maxLength={2200} />}
            </div>
            <header className="nk-studio__top">
              <button type="button" className="nk-studio__icon" onClick={back} aria-label={ui("Back to camera")}><ArrowLeft className="h-5 w-5" /></button>
              <span className="nk-studio__hint">{state.items.length ? ui("{{used}} of {{total}}", { used: formatClock(usedMs), total: formatClock(MOMENT_TOTAL_MAX_MS) }) : ui("Text Moment")}</span>
              {active ? <div className="nk-studio__row">
                {isLaunchFeatureEnabled("mediaTrim") && active.kind === "video" && active.durationMs && state.mode === "review" && <button type="button" className="nk-studio__icon" onClick={() => { setDescribing(false); setTrimming((open) => !open); }} aria-pressed={trimming} aria-label={ui("Trim video")}><Scissors className="h-5 w-5" /></button>}
                {state.mode === "review" && <button type="button" className={`nk-studio__icon${altRequired && missingAlt.has(active.id) ? " has-flag" : ""}`} onClick={() => { setTrimming(false); setDescribing((open) => !open); }} aria-pressed={describing} aria-label={ui(altRequired && missingAlt.has(active.id) ? "Add description (required)" : "Description and cover")}><Captions className="h-5 w-5" /></button>}
                <button type="button" className="nk-studio__icon" onClick={() => dispatch({ type: "remove", id: active.id })} aria-label={ui("Delete this item")}><Trash2 className="h-5 w-5" /></button>
              </div> : <span className="w-11" />}
            </header>
            <div className="nk-studio__bottom">
              {describing && active ? (
                <DescribePanel
                  key={active.id}
                  item={active}
                  position={state.items.findIndex((item) => item.id === active.id) + 1}
                  url={urlFor(active)}
                  translate={ui}
                  altRequired={altRequired}
                  onAlt={(text) => dispatch({ type: "alt", id: active.id, text })}
                  onCaptions={(vtt) => dispatch({ type: "captions", id: active.id, vtt })}
                  onCover={(timeMs) => { dispatch({ type: "cover", id: active.id, timeMs }); const v = stageVideoRef.current; if (v) { v.pause(); v.currentTime = timeMs / 1000; } }}
                  onClose={() => setDescribing(false)}
                />
              ) : isLaunchFeatureEnabled("mediaTrim") && trimming && active && active.kind === "video" ? (
                <TrimPanel
                  key={active.id}
                  item={active}
                  translate={ui}
                  onSeek={(ms) => { const video = stageVideoRef.current; if (video) { video.pause(); video.currentTime = ms / 1000; } }}
                  onApply={(file, durationMs) => dispatch({ type: "replace", id: active.id, item: trimmedItem(active, file, durationMs) })}
                  onReset={() => dispatch({ type: "replace", id: active.id, item: untrimmedItem(active) })}
                  onClose={() => setTrimming(false)}
                />
              ) : (
                <>
              {state.items.length > 0 && (
                <div className="nk-studio__tray" role="listbox" aria-label={ui("Your items")}>
                  {state.items.map((item, index) => (
                    <div key={item.id} className="nk-studio__thumbwrap">
                      <button type="button" role="option" aria-selected={item.id === active?.id} className={`nk-studio__thumb${item.id === active?.id ? " is-on" : ""}`} onClick={() => dispatch({ type: "select", id: item.id })} aria-label={ui("{{kind}} {{number}}{{duration}}", { kind: ui(item.kind === "photo" ? "Photo" : "Video"), number: index + 1, duration: item.durationMs ? `, ${formatClock(item.durationMs)}` : "" })}>
                        {item.kind === "photo" ? <img src={urlFor(item)} alt="" /> : <video src={urlFor(item)} muted playsInline preload="metadata" />}
                        {missingAlt.has(item.id) && <i className="nk-studio__flag" aria-hidden="true" />}
                      </button>
                      {item.id === active?.id && state.items.length > 1 && <div className="nk-studio__reorder">
                        <button type="button" disabled={index === 0} onClick={() => dispatch({ type: "move", id: item.id, to: index - 1 })} aria-label={ui("Move earlier")}><ChevronLeft className="h-3.5 w-3.5" /></button>
                        <button type="button" disabled={index === state.items.length - 1} onClick={() => dispatch({ type: "move", id: item.id, to: index + 1 })} aria-label={ui("Move later")}><ChevronRight className="h-3.5 w-3.5" /></button>
                      </div>}
                    </div>
                  ))}
                  {canAddItem(state.items) && <button type="button" className="nk-studio__thumb nk-studio__add" onClick={() => dispatch({ type: "mode", mode: "capture" })} aria-label={ui("Add another")}><Plus className="h-5 w-5" /></button>}
                </div>
              )}
              {state.items.length > 0 && <input className="nk-studio__caption" value={state.caption} onChange={(e) => dispatch({ type: "caption", caption: e.target.value })} placeholder={ui("Add a caption…")} aria-label={ui("Caption")} maxLength={2200} />}
              {state.error && state.mode === "review" && <p className="nk-studio__notice" role="alert">{ui(state.error)}</p>}
              <button type="button" className="nk-studio__primary" disabled={!state.items.length && !state.caption.trim()} onClick={() => dispatch({ type: "mode", mode: "publish" })}>{ui("Next")} <ChevronRight className="h-5 w-5" /></button>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Layer 3: destination sheet — a sheet, not a page, so the work stays in view */}
      <AnimatePresence>
        {(state.mode === "publish" || state.mode === "publishing") && (
          <motion.div key="sheet" className="nk-studio__sheet" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring}>
            <div className="nk-studio__grab" aria-hidden="true" />
            {state.mode === "publishing" ? (
              <div className="nk-studio__publishing" role="status" aria-live="polite">
                <p>{progressLabel(state.progress.label || "Working…")}</p>
                <p>{ui("Keep this screen open until publishing finishes.")}</p>
                <div className="nk-studio__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.progress.percent}><span style={{ width: `${state.progress.percent}%` }} /></div>
                <button type="button" className="nk-studio__pill" onClick={back}>{ui("Cancel")}</button>
              </div>
            ) : (
              <>
                <h2>{ui("Share to")}</h2>
                <div className="nk-studio__dests" role="radiogroup" aria-label={ui("Destination")}>
                   {(["moment", "exchange_spark", "family_story"] as StudioDestination[]).filter((d) => (
                   props.responseToStoryId ? d === "moment"
                     : d === "family_story" ? Boolean(props.familySpaceId || familySpaces.length)
                       : d !== "exchange_spark" || (props.exchangeListings?.length ?? 0) > 0 || props.exchangeListingId
                 )).map((dest) => (
                    <button key={dest} type="button" role="radio" aria-checked={state.destination === dest} disabled={!availability[dest].ok && !(dest === "moment" && !state.items.length && state.caption.trim())}
                      className={state.destination === dest ? "is-on" : ""} onClick={() => dispatch({ type: "destination", destination: dest })}>
                      <strong>{destinationLabel(dest)}</strong>
                      <small>{availability[dest].ok || (dest === "moment" && !state.items.length) ? (dest === "moment" ? ui("Visible 24 hours") : dest === "exchange_spark" ? ui("On your listing") : ui("Private, kept")) : ui(availability[dest].reason ?? "Destination is not available.")}</small>
                    </button>
                  ))}
                </div>
                {(state.destination === "family_story" || (offerFamily && state.destination === "moment" && state.saveOriginalPrivately)) && (
                  <label className="nk-studio__listing">
                    <span>{ui("Save originals to a private Family Story")}</span>
                    {familySpacesLoading ? <small role="status">{ui("Loading writable Family Spaces…")}</small> : familySpacesError ? <small role="alert">{ui(familySpacesError)}</small> : (
                      <select value={props.familySpaceId ?? ""} onChange={(event) => props.onFamilySpaceChange?.(event.target.value ? Number(event.target.value) : null)} aria-label={ui("Choose a private Family Space")}>
                        <option value="">{ui("Choose a Family Space")}</option>
                        {familySpaces.map((family) => <option key={family.id} value={family.id}>{family.name}</option>)}
                      </select>
                    )}
                  </label>
                )}
                {state.destination === "exchange_spark" && (
                  <label className="nk-studio__listing">
                    <span>{ui("Choose an active Exchange listing")}</span>
                    <select value={selectedListingId} onChange={(event) => {
                      setSelectedListingId(event.target.value);
                      props.onExchangeListingChange?.(event.target.value);
                    }} aria-label={ui("Choose an active Exchange listing")}>
                      <option value="">{ui("Choose a listing")}</option>
                      {(props.exchangeListings ?? []).map((listing) => <option key={listing.id} value={listing.id}>{listing.title} · {listing.neighborhood}</option>)}
                    </select>
                  </label>
                )}
                {availability.moment.note && state.destination === "moment" && <p className="nk-studio__notice" role="status">{ui(availability.moment.note)}</p>}
                {offerFamily && state.destination === "moment" && (
                  <label className="nk-studio__offer"><input type="checkbox" checked={state.saveOriginalPrivately} onChange={(e) => dispatch({ type: "saveOriginal", value: e.target.checked })} />
                    <span><ShieldCheck className="inline h-4 w-4" /> {ui("Also save the full originals as a private Family Story. Your Moment will use the earliest clips that fit {{duration}}.").replace("{{duration}}", formatClock(MOMENT_TOTAL_MAX_MS))}</span></label>
                )}
                {state.destination === "moment" && state.items.length > 0 && (
                  <label className="nk-studio__field">
                    <span>{ui("Tags (optional)")}</span>
                    <input value={state.tagsInput} onChange={(e) => dispatch({ type: "tags", value: e.target.value })} placeholder={ui("food, neighbors, fort-worth")} aria-invalid={Boolean(tagsProblem)} autoCapitalize="none" />
                    {tagsProblem && <small role="alert" className="is-error">{ui(tagsProblem)}</small>}
                  </label>
                )}
                {a11yIssues.length > 0 && state.destination === "moment" && (
                  <div className="nk-studio__notice" role="alert">
                    <p>{accessibilityIssueText(a11yIssues[0])}</p>
                    <button type="button" className="nk-studio__pill" onClick={() => { dispatch({ type: "select", id: a11yIssues[0].itemId }); dispatch({ type: "mode", mode: "review" }); setTrimming(false); setDescribing(true); }}>
                      {a11yIssues.length > 1 ? ui("Fix now ({{count}} to go)").replace("{{count}}", String(a11yIssues.length)) : ui("Fix now")}
                    </button>
                  </div>
                )}
                {state.error && <p className="nk-studio__notice" role="alert">{ui(state.error)}</p>}
                <button type="button" className="nk-studio__primary" onClick={() => void publish()} disabled={adding || (state.destination === "moment" && (a11yIssues.length > 0 || Boolean(tagsProblem))) || (state.destination === "exchange_spark" && !(Number(selectedListingId) > 0))}>{ui("Share")} {destinationLabel(state.destination)}</button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {confirmDiscard && (
        <div className="nk-studio__scrim" role="alertdialog" aria-label={ui("Discard your work?")}>
          <div className="nk-studio__card"><p>{state.items.length ? ui("Discard {{count}} items and unsaved changes?", { count: state.items.length }) : ui("Discard your unsaved text?")}</p>
            <div className="nk-studio__row"><button type="button" className="nk-studio__pill" onClick={() => setConfirmDiscard(false)}>{ui("Keep editing")}</button><button type="button" className="nk-studio__pill is-danger" onClick={() => { setConfirmDiscard(false); onClose(); }}>{ui("Discard")}</button></div></div>
        </div>
      )}
    </div>,
    document.body,
  );
}

export default MediaStudio;
