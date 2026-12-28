import { ArrowRight, Camera, Flashlight, ImagePlus, LockKeyhole, Pause, Play, RotateCcw, ShieldCheck, SwitchCamera, Timer, Type, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  STORY_CAMERA_CLIP_MAX_MS,
  STORY_CAMERA_MAX_ITEMS,
  STORY_CAMERA_MAX_RECORDING_MS,
  storyCameraConstraints,
  storyCameraErrorMessage,
  chooseRecorderMimeType,
  recordedVideoMimeType,
  storyCameraPlaybackErrorMessage,
  type StoryCameraFacingMode,
} from "./story-camera-utils";

const MAX_RECORDING_MS = STORY_CAMERA_MAX_RECORDING_MS;
// Stop half a second early so encoder overrun never exceeds the server's cap.
const CLIP_MAX_MS = STORY_CAMERA_CLIP_MAX_MS - 500;
const MAX_ITEMS = STORY_CAMERA_MAX_ITEMS;

function recorderMimeType(hasAudio: boolean) {
  const probe = document.createElement("video");
  return chooseRecorderMimeType(
    hasAudio,
    (type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type),
    (type) => probe.canPlayType(type),
  );
}

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function isDocumentHidden() {
  return document.visibilityState === "hidden";
}

export function StoryCameraRecorder({ onUse, onCancel, onGallery, onText, allowText, singleVideo = false, ui = (source: string) => source }: {
  onUse: (files: File[], videoMs: number) => void;
  /** One video clip only, as an Exchange Spark needs. */
  singleVideo?: boolean;
  onCancel: () => void;
  onGallery: () => void;
  onText: () => void;
  allowText: boolean;
  ui?: (source: string) => string;
}) {
  const maxItems = singleVideo ? 1 : MAX_ITEMS;
  const maxRecordingMs = singleVideo ? CLIP_MAX_MS : MAX_RECORDING_MS;
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const cameraSetupContinueRef = useRef<HTMLButtonElement>(null);
  const shutterButtonRef = useRef<HTMLButtonElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingAudioRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingStartingRef = useRef(false);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const elapsedRef = useRef(0);
  const isPausedRef = useRef(false);
  const stopDurationMsRef = useRef<number | null>(null);
  const recordingFailedRef = useRef(false);
  const recordedVideoMsRef = useRef(0);
  const videoDurationByFileRef = useRef(new Map<File, number>());
  const phaseRef = useRef<"idle" | "camera" | "countdown" | "recording" | "paused" | "preview">("idle");
  const photoCapturePendingRef = useRef(false);
  const cameraPermissionConfirmedRef = useRef(false);
  const clipsRef = useRef<File[]>([]);
  const fileRef = useRef<File | null>(null);
  const cancelledRef = useRef(false);
  const disposedRef = useRef(false);
  const requestIdRef = useRef(0);
  const stopForInterruptionRef = useRef<() => void>(() => {});
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [phase, setPhase] = useState<"idle" | "camera" | "countdown" | "recording" | "paused" | "preview">("idle");
  const [cameraSetupOpen, setCameraSetupOpen] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [clips, setClips] = useState<File[]>([]);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [error, setError] = useState("");
  const [facingMode, setFacingMode] = useState<StoryCameraFacingMode>("user");
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [countdownEnabled, setCountdownEnabled] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [recordedVideoMs, setRecordedVideoMs] = useState(0);
  const [cameraSwitching, setCameraSwitching] = useState(false);
  const [cameraRequesting, setCameraRequesting] = useState(false);
  const [captureMode, setCaptureMode] = useState<"video" | "photo">("video");
  const [micUnavailable, setMicUnavailable] = useState(false);
  phaseRef.current = phase;
  clipsRef.current = clips;
  fileRef.current = file;

  const stopRecordingAudio = () => {
    stopStream(recordingAudioRef.current);
    recordingAudioRef.current = null;
  };
  const clearTimer = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  };
  const clearCountdown = () => {
    if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    countdownTimerRef.current = null;
    if (!disposedRef.current) setCountdown(0);
  };
  const stopTracks = () => {
    stopStream(streamRef.current);
    stopRecordingAudio();
    streamRef.current = null;
    setTorchSupported(false);
    setTorchOn(false);
    if (videoRef.current) videoRef.current.srcObject = null;
  };
  const updateRecordedVideoMs = (amount: number) => {
    recordedVideoMsRef.current = Math.min(maxRecordingMs, recordedVideoMsRef.current + amount);
    setRecordedVideoMs(recordedVideoMsRef.current);
  };
  const requestRecorderStop = (recorder: MediaRecorder) => {
    if (recorder.state === "inactive") return;
    stopDurationMsRef.current = isPausedRef.current
      ? elapsedRef.current
      : elapsedRef.current + Math.max(0, Date.now() - startedAtRef.current);
    clearTimer();
    if (recorder.state === "recording") {
      try { recorder.requestData(); } catch { /* The stop event still flushes the last chunk. */ }
    }
    recorder.stop();
  };
  const stopForInterruption = () => {
    requestIdRef.current += 1;
    setCameraSwitching(false);
    setCameraSetupOpen(false);
    clearTimer();
    clearCountdown();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") requestRecorderStop(recorder);
    stopTracks();
    if (!recorder || recorder.state === "inactive") {
      const savedClips = clipsRef.current;
      if (savedClips.length) {
        setFile(fileRef.current ?? savedClips.at(-1) ?? null);
        setPhase("preview");
      } else if (phaseRef.current !== "preview") {
        setPhase("idle");
      }
    }
  };
  stopForInterruptionRef.current = stopForInterruption;

  useEffect(() => {
    disposedRef.current = false;
    const video = videoRef.current;
    const onVisibilityChange = () => {
      if (isDocumentHidden()) stopForInterruptionRef.current();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposedRef.current = true;
      cancelledRef.current = true;
      requestIdRef.current += 1;
      clearTimer();
      clearCountdown();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      stopStream(streamRef.current);
      stopStream(recordingAudioRef.current);
      recordingAudioRef.current = null;
      streamRef.current = null;
      if (video) video.srcObject = null;
    };
  }, []);

  useEffect(() => {
    const live = phase === "camera" || phase === "countdown" || phase === "recording" || phase === "paused";
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!live || !video || !stream) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    void video.play().catch(() => {
      if (!disposedRef.current && phaseRef.current !== "preview") {
        setError("The camera preview could not be resumed. Try reopening the camera.");
      }
    });
  }, [phase]);

  const previewUrlRef = useRef("");
  useEffect(() => {
    if (!file) {
      previewUrlRef.current = "";
      setPreviewUrl("");
      return;
    }
    const url = URL.createObjectURL(file);
    const previous = previewUrlRef.current;
    previewUrlRef.current = url;
    setPreviewUrl(url);
    setError("");
    return () => {
      window.setTimeout(() => {
        if (previewUrlRef.current !== url) URL.revokeObjectURL(url);
      }, 1500);
      if (previous) window.setTimeout(() => URL.revokeObjectURL(previous), 1500);
    };
  }, [file]);

  const activeElapsed = () => elapsedRef.current + (Date.now() - startedAtRef.current);
  const clipRoom = () => Math.min(CLIP_MAX_MS, Math.max(0, maxRecordingMs - recordedVideoMsRef.current));
  const tick = () => {
    const remaining = clipRoom();
    const next = Math.min(activeElapsed(), remaining);
    setElapsed(next);
    if (next >= remaining) {
      if (recorderRef.current) requestRecorderStop(recorderRef.current);
    }
  };
  const startClock = () => {
    clearTimer();
    timerRef.current = setInterval(tick, 200);
  };

  const startCamera = async () => {
    setError("");
    cancelledRef.current = false;
    if (streamRef.current) {
      setPhase("camera");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera access is not supported in this browser. Choose media from your device.");
      return;
    }
    const requestId = ++requestIdRef.current;
    const constraints = storyCameraConstraints(facingMode);
    const hasLiveMic = recordingAudioRef.current?.getAudioTracks().some(
      (track) => track.readyState === "live",
    ) ?? false;
    let stream: MediaStream;
    let acquiredAudio: MediaStream | null = null;
    const discardNewAudio = () => {
      if (!acquiredAudio) return;
      stopStream(acquiredAudio);
      if (recordingAudioRef.current === acquiredAudio) recordingAudioRef.current = null;
    };
    setCameraRequesting(true);
    try {
      if (hasLiveMic) {
        setMicUnavailable(false);
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } else {
        if (recordingAudioRef.current) stopRecordingAudio();
        try {
          const combined = await navigator.mediaDevices.getUserMedia({ ...constraints, audio: true });
          stream = new MediaStream(combined.getVideoTracks());
          const audioTracks = combined.getAudioTracks().filter((track) => track.readyState === "live");
          if (audioTracks.length) {
            acquiredAudio = new MediaStream(audioTracks);
            recordingAudioRef.current = acquiredAudio;
            setMicUnavailable(false);
          } else {
            setMicUnavailable(true);
          }
        } catch {
          // A microphone denial must not block video-only recording.
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          setMicUnavailable(true);
        }
      }
      if (disposedRef.current || cancelledRef.current || isDocumentHidden() || requestId !== requestIdRef.current) {
        stopStream(stream);
        discardNewAudio();
        return;
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const capabilities = typeof track?.getCapabilities === "function"
        ? track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean }
        : undefined;
      setTorchSupported(Boolean(capabilities?.torch));
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (disposedRef.current || cancelledRef.current || requestId !== requestIdRef.current) {
        stopStream(stream);
        discardNewAudio();
        if (streamRef.current === stream) {
          streamRef.current = null;
          setTorchSupported(false);
          setTorchOn(false);
        }
        return;
      }
      setPhase("camera");
    } catch (reason) {
      if (requestId === requestIdRef.current) stopTracks();
      if (!disposedRef.current && !cancelledRef.current && requestId === requestIdRef.current) {
        setError(storyCameraErrorMessage(reason));
      }
    } finally {
      if (!disposedRef.current && requestId === requestIdRef.current) setCameraRequesting(false);
    }
  };

  const openCameraSetup = () => {
    if (cameraRequesting) return;
    setError("");
    if (cameraPermissionConfirmedRef.current) {
      void startCamera();
      return;
    }
    setCameraSetupOpen(true);
  };
  const closeCameraSetup = () => {
    setCameraSetupOpen(false);
    window.requestAnimationFrame(() => shutterButtonRef.current?.focus());
  };
  const confirmCameraSetup = () => {
    cameraPermissionConfirmedRef.current = true;
    setCameraSetupOpen(false);
    void startCamera();
  };
  const chooseMediaInstead = () => {
    setCameraSetupOpen(false);
    onGallery();
  };

  useEffect(() => {
    if (!cameraSetupOpen) return;
    const frame = window.requestAnimationFrame(() => cameraSetupContinueRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [cameraSetupOpen]);

  const beginRecording = async () => {
    const stream = streamRef.current;
    const requestId = requestIdRef.current;
    if (clipsRef.current.length >= maxItems) {
      setError("A Spark can contain up to six clips. Add the clips you have or remove one first.");
      return;
    }
    if (recordedVideoMsRef.current >= maxRecordingMs) {
      setError(singleVideo ? "An Exchange Spark is one clip of up to 60 seconds." : "A Moments Spark can hold up to 180 seconds of video, in clips of 60 seconds. Add the clips you have or retake one.");
      return;
    }
    if (!stream || typeof MediaRecorder === "undefined") {
      setError("Video recording is not supported in this browser. You can still take a photo or choose a video.");
      return;
    }
    if (recordingStartingRef.current) return;
    recordingStartingRef.current = true;
    try {
      const recordingStream = stream;
      if (disposedRef.current || cancelledRef.current || isDocumentHidden() || requestId !== requestIdRef.current) return;
      const audioTracks = recordingAudioRef.current?.getAudioTracks().filter((track) => track.readyState === "live") ?? [];
      setMicUnavailable(audioTracks.length === 0);
      const mimeType = recorderMimeType(audioTracks.length > 0);
      if (!mimeType) {
        setError("This browser cannot record a supported video format.");
        return;
      }
      chunksRef.current = [];
      const recorderInput = new MediaStream([...recordingStream.getVideoTracks(), ...audioTracks]);
      const recorder = new MediaRecorder(recorderInput, { mimeType });
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        recordingFailedRef.current = true;
        clearTimer();
        requestRecorderStop(recorder);
        stopTracks();
        if (!disposedRef.current) {
          setPhase("idle");
          setError("Recording stopped because the camera reported an error. Try again.");
        }
      };
      recorder.onstop = () => {
        clearTimer();
        if (disposedRef.current || cancelledRef.current) return;
        const duration = stopDurationMsRef.current ?? (isPausedRef.current ? elapsedRef.current : activeElapsed());
        stopDurationMsRef.current = null;
        const spent = Math.min(duration, clipRoom());
        elapsedRef.current = 0;
        isPausedRef.current = false;
        setElapsed(0);
        if (recordingFailedRef.current) {
          recordingFailedRef.current = false;
          const savedClips = clipsRef.current;
          if (savedClips.length) {
            setFile(fileRef.current ?? savedClips.at(-1) ?? null);
            setPhase("preview");
          } else {
            setPhase("idle");
          }
          stopRecordingAudio();
          return;
        }
        const actualMimeType = recordedVideoMimeType(chunksRef.current, recorder.mimeType, mimeType);
        const blob = new Blob(chunksRef.current, { type: actualMimeType });
        if (!blob.size) {
          const savedClips = clipsRef.current;
          if (savedClips.length && !streamRef.current) {
            setFile(fileRef.current ?? savedClips.at(-1) ?? null);
            setPhase("preview");
          } else {
            setPhase(streamRef.current ? "camera" : "idle");
          }
          setError("No video was recorded. Try again.");
          stopRecordingAudio();
          return;
        }
        updateRecordedVideoMs(spent);
        const baseType = actualMimeType.split(";")[0];
        const recorded = new File([blob], `spark-${Date.now()}.${baseType === "video/mp4" ? "mp4" : "webm"}`, {
          type: baseType,
          lastModified: Date.now(),
        });
        videoDurationByFileRef.current.set(recorded, spent);
        fileRef.current = recorded;
        setFile(recorded);
        const nextClips = [...clipsRef.current, recorded];
        clipsRef.current = nextClips;
        setClips(nextClips);
        setPreviewPlaying(false);
        setError("");
        stopTracks();
        setPhase("preview");
      };
      elapsedRef.current = 0;
      isPausedRef.current = false;
      stopDurationMsRef.current = null;
      recordingFailedRef.current = false;
      setElapsed(0);
      startedAtRef.current = Date.now();
      recorder.start();
      const preview = videoRef.current;
      if (preview && preview.srcObject === recordingStream) void preview.play().catch(() => undefined);
      setPhase("recording");
      startClock();
    } catch (reason) {
      stopRecordingAudio();
      if (!disposedRef.current && requestId === requestIdRef.current) {
        setPhase(streamRef.current ? "camera" : "idle");
        setError(storyCameraErrorMessage(reason));
      }
    } finally {
      recordingStartingRef.current = false;
    }
  };

  const startRecording = () => {
    setError("");
    if (!countdownEnabled) {
      void beginRecording();
      return;
    }
    setPhase("countdown");
    setCountdown(3);
    let remaining = 3;
    countdownTimerRef.current = setInterval(() => {
      remaining -= 1;
      setCountdown(remaining);
      if (remaining <= 0) {
        clearCountdown();
        if (!disposedRef.current && !cancelledRef.current) void beginRecording();
      }
    }, 1000);
  };

  const capturePhoto = () => {
    if (clipsRef.current.length >= maxItems) {
      setError("A Spark can contain up to six clips. Add the clips you have or remove one first.");
      return;
    }
    const video = videoRef.current;
    if (photoCapturePendingRef.current) return;
    if (!video?.videoWidth || !video.videoHeight) {
      setError("The camera is not ready yet. Try again in a moment.");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      setError("A photo could not be captured in this browser.");
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    photoCapturePendingRef.current = true;
    canvas.toBlob((blob) => {
      photoCapturePendingRef.current = false;
      if (disposedRef.current || cancelledRef.current) return;
      if (!blob) {
        setError("A photo could not be captured. Try again.");
        return;
      }
      const photo = new File([blob], `spark-${Date.now()}.jpg`, { type: "image/jpeg", lastModified: Date.now() });
      const nextClips = [...clipsRef.current, photo];
      clipsRef.current = nextClips;
      setClips(nextClips);
      fileRef.current = photo;
      setFile(photo);
      stopTracks();
      setPhase("preview");
    }, "image/jpeg", 0.92);
  };
  const handleShutter = () => {
    if (phase === "idle") {
      openCameraSetup();
      return;
    }
    if (phase !== "camera") return;
    if (captureMode === "photo") capturePhoto();
    else startRecording();
  };

  const pause = () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") return;
    const updated = Math.min(elapsedRef.current + Date.now() - startedAtRef.current, clipRoom());
    elapsedRef.current = updated;
    isPausedRef.current = true;
    setElapsed(updated);
    recorder.pause();
    clearTimer();
    setPhase("paused");
  };
  const resume = () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "paused") return;
    if (elapsedRef.current >= CLIP_MAX_MS || recordedVideoMsRef.current + elapsedRef.current >= maxRecordingMs) {
      requestRecorderStop(recorder);
      return;
    }
    startedAtRef.current = Date.now();
    isPausedRef.current = false;
    recorder.resume();
    setPhase("recording");
    startClock();
  };
  const finish = () => {
    const recorder = recorderRef.current;
    if (recorder) requestRecorderStop(recorder);
  };
  const retake = () => {
    const currentClips = clipsRef.current;
    const remaining = currentClips.slice(0, -1);
    const removed = currentClips.at(-1);
    if (removed) {
      const reclaimedMs = videoDurationByFileRef.current.get(removed) ?? 0;
      videoDurationByFileRef.current.delete(removed);
      recordedVideoMsRef.current = Math.max(0, recordedVideoMsRef.current - reclaimedMs);
      setRecordedVideoMs(recordedVideoMsRef.current);
    }
    clipsRef.current = remaining;
    fileRef.current = remaining.at(-1) ?? null;
    setClips(remaining);
    setFile(fileRef.current);
    setElapsed(0);
    elapsedRef.current = 0;
    setError("");
    if (remaining.length) setPhase("preview");
    else if (streamRef.current) setPhase("camera");
    else {
      setPhase("idle");
      void startCamera();
    }
  };
  const recordAnother = () => {
    fileRef.current = null;
    setFile(null);
    setElapsed(0);
    elapsedRef.current = 0;
    setError("");
    if (streamRef.current) setPhase("camera");
    else {
      setPhase("idle");
      void startCamera();
    }
  };
  const flipCamera = async () => {
    if (cameraSwitching || phaseRef.current !== "camera" || !streamRef.current || !navigator.mediaDevices?.getUserMedia) return;
    const nextFacing = facingMode === "environment" ? "user" : "environment";
    const previousFacing = facingMode;
    const requestId = ++requestIdRef.current;
    setCameraSwitching(true);
    setError("");
    stopStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setTorchSupported(false);
    setTorchOn(false);
    const acquireCamera = (mode: StoryCameraFacingMode, exact: boolean) => navigator.mediaDevices.getUserMedia(storyCameraConstraints(mode, exact));
    try {
      const nextStream = await acquireCamera(nextFacing, true);
      if (disposedRef.current || cancelledRef.current || isDocumentHidden() || requestId !== requestIdRef.current) {
        stopStream(nextStream);
        return;
      }
      streamRef.current = nextStream;
      const track = nextStream.getVideoTracks()[0];
      const capabilities = typeof track?.getCapabilities === "function"
        ? track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean }
        : undefined;
      setTorchSupported(Boolean(capabilities?.torch));
      if (videoRef.current) {
        videoRef.current.srcObject = nextStream;
        void videoRef.current.play().catch(() => {
          if (!disposedRef.current && streamRef.current === nextStream) setError("The camera preview could not be resumed. Try reopening the camera.");
        });
      }
      setFacingMode(nextFacing);
      setPhase("camera");
    } catch {
      if (disposedRef.current || cancelledRef.current || isDocumentHidden() || requestId !== requestIdRef.current) return;
      stopStream(streamRef.current);
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      try {
        const restoredStream = await acquireCamera(previousFacing, false);
        if (disposedRef.current || cancelledRef.current || isDocumentHidden() || requestId !== requestIdRef.current) {
          stopStream(restoredStream);
          return;
        }
        streamRef.current = restoredStream;
        const track = restoredStream.getVideoTracks()[0];
        const capabilities = typeof track?.getCapabilities === "function"
          ? track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean }
          : undefined;
        setTorchSupported(Boolean(capabilities?.torch));
        if (videoRef.current) {
          videoRef.current.srcObject = restoredStream;
          void videoRef.current.play().catch(() => {
            if (!disposedRef.current && streamRef.current === restoredStream) setError("The camera preview could not be resumed. Try reopening the camera.");
          });
        }
        setFacingMode(previousFacing);
        setPhase("camera");
        setError("That camera could not be opened. The previous camera has been restored.");
      } catch (restoreError) {
        if (disposedRef.current || requestId !== requestIdRef.current) return;
        stopTracks();
        setPhase("idle");
        setError(restoreError instanceof Error
          ? `Could not switch cameras or restore the previous camera: ${restoreError.message}`
          : "Could not switch cameras or restore the previous camera. Start the camera to try again.");
      }
    } finally {
      if (!disposedRef.current && requestId === requestIdRef.current) setCameraSwitching(false);
    }
  };
  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const nextTorch = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: nextTorch } as MediaTrackConstraintSet] });
      if (streamRef.current?.getVideoTracks()[0] === track && !disposedRef.current) {
        setTorchOn(nextTorch);
        setError("");
      }
    } catch {
      if (!disposedRef.current && streamRef.current?.getVideoTracks()[0] === track) {
        setTorchSupported(false);
        setTorchOn(false);
        setError("The torch could not be enabled on this camera.");
      }
    }
  };
  const cancel = () => {
    cancelledRef.current = true;
    requestIdRef.current += 1;
    setCameraSetupOpen(false);
    clearTimer();
    clearCountdown();
    setCameraSwitching(false);
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    stopTracks();
    onCancel();
  };

  const togglePreviewPlayback = () => {
    const video = previewVideoRef.current;
    if (!video) return;
    if (video.paused) {
      video.muted = false;
      void video.play().catch((reason) => {
        const message = storyCameraPlaybackErrorMessage(reason);
        if (message && !disposedRef.current && video === previewVideoRef.current && previewUrlRef.current) setError(message);
      });
      return;
    }
    video.pause();
  };

  const totalSeconds = Math.ceil((recordedVideoMs + elapsed) / 1000);
  const capSeconds = Math.ceil(maxRecordingMs / 1000);
  const remainingSeconds = Math.max(0, Math.ceil((maxRecordingMs - recordedVideoMs - elapsed) / 1000));
  const clipSecondsLeft = Math.max(0, Math.ceil((Math.min(CLIP_MAX_MS, maxRecordingMs - recordedVideoMs) - elapsed) / 1000));
  const overFamilyStory = recordedVideoMs + elapsed > 180_000;
  const recordingStatus = ui("{{total}} / {{cap}} video seconds recorded · {{remaining}} seconds remaining")
    .replace("{{total}}", String(totalSeconds))
    .replace("{{cap}}", String(capSeconds))
    .replace("{{remaining}}", String(remainingSeconds));
  const statusText = `${cameraSwitching ? `${ui("Switching cameras…")} ` : ""}${error ? `${ui(error)} · ` : ""}${phase === "preview"
    ? ui("Preview {{clips}} of {{max}} clips · {{total}} / {{cap}} video seconds recorded · {{remaining}} seconds remaining")
      .replace("{{clips}}", String(clips.length))
      .replace("{{max}}", String(maxItems))
      .replace("{{total}}", String(Math.ceil(recordedVideoMs / 1000)))
      .replace("{{cap}}", String(capSeconds))
      .replace("{{remaining}}", String(Math.max(0, Math.ceil((maxRecordingMs - recordedVideoMs) / 1000))))
    : recordingStatus}`;

  return <div className={`nia-spark-camera fixed inset-0 z-[120] h-[100dvh] w-screen overflow-hidden bg-[#193d3b] text-[#f7f5eb] ${phase === "preview" ? "nia-spark-camera--playback flex flex-col" : ""}`} role="dialog" aria-modal="true" aria-label={ui("Spark camera")} data-testid="dialog-spark-camera">
    <div className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#193d3b]">
      <header className="nia-spark-camera__bar absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
        <button type="button" onClick={cancel} aria-label={ui("Cancel camera")} className="nia-spark-camera__glass focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e5c66b]" data-testid="button-cancel-spark-camera"><X aria-hidden="true" /></button>
        <div className="nia-spark-camera__brand" aria-label={ui("Spark Studio")}>
          <span className="nia-spark-camera__brand-mark" aria-hidden="true">N</span>
          <span><strong>{ui("Spark Studio")}</strong><small>{ui(phase === "preview" ? "Review your capture" : singleVideo ? "Exchange Spark · up to 60 seconds" : "Moments Spark · up to 180 seconds, in 60-second clips")}</small></span>
        </div>
        <div className="nia-spark-camera__header-actions">
          <div className="nia-spark-camera__duration" aria-label={ui("{{total}} of {{cap}} seconds recorded").replace("{{total}}", String(totalSeconds)).replace("{{cap}}", String(capSeconds))}>{totalSeconds}s / {capSeconds}s</div>
          {clips.length > 0 && (
            <button type="button" onClick={() => onUse(clips, recordedVideoMsRef.current)} className="nia-spark-camera__next" data-testid="button-use-spark-camera">{ui("Next")} <ArrowRight aria-hidden="true" className="h-4 w-4" /></button>
          )}
        </div>
      </header>

      <div className="nia-spark-camera__stage absolute inset-0 bg-black">
        {phase !== "preview" && <video ref={videoRef} muted playsInline autoPlay className="h-full w-full object-cover" aria-label={ui("Live Spark camera preview")} />}
        {phase === "idle" && !cameraRequesting && !cameraSetupOpen && (
          <div className="nia-spark-camera__off-state" role="status" data-testid="status-spark-camera-off">
            <span className="nia-spark-camera__off-icon"><Camera aria-hidden="true" /></span>
            <span className="nia-spark-camera__eyebrow">{ui("Your choice, always")}</span>
            <h1>{ui("Your viewfinder is ready.")}</h1>
            <p>{ui("Your camera stays off until you choose to open it. Tap the shutter when you’re ready.")}</p>
            <span className="nia-spark-camera__privacy-note"><ShieldCheck aria-hidden="true" /> {ui("Only your selected neighbors can see this Spark.")}</span>
          </div>
        )}
        {phase === "idle" && cameraRequesting && (
          <div className="nia-spark-camera__off-state" role="status" aria-live="polite">
            <span className="nia-spark-camera__off-icon"><Camera aria-hidden="true" /></span>
            <h1>{ui("Opening your camera…")}</h1>
            <p>{ui("Your camera preview will appear here.")}</p>
          </div>
        )}
        {cameraSetupOpen && (
          <div className="nia-spark-camera__consent-scrim">
            <section
              className="nia-spark-camera__consent-card"
              role="group"
              aria-labelledby="spark-camera-consent-title"
              aria-describedby="spark-camera-consent-copy"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  closeCameraSetup();
                  return;
                }
                if (event.key === "Tab") {
                  event.stopPropagation();
                  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
                  const first = controls[0];
                  const last = controls[controls.length - 1];
                  if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last?.focus();
                  } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first?.focus();
                  }
                }
              }}
            >
              <button type="button" onClick={closeCameraSetup} className="nia-spark-camera__consent-close" aria-label={ui("Close camera setup")}><X aria-hidden="true" /></button>
              <span className="nia-spark-camera__consent-icon"><Camera aria-hidden="true" /></span>
              <span className="nia-spark-camera__eyebrow">{ui("Your choice, always")}</span>
              <h2 id="spark-camera-consent-title">{ui("Ready to use your camera?")}</h2>
              <p id="spark-camera-consent-copy">{ui("Continuing requests camera and microphone access. If microphone access is unavailable, you can still take photos or record silent video.")}</p>
              <span className="nia-spark-camera__consent-privacy"><LockKeyhole aria-hidden="true" /> {ui("You can choose media from your device instead.")}</span>
              <button ref={cameraSetupContinueRef} type="button" onClick={confirmCameraSetup} className="nia-spark-camera__consent-primary" data-testid="button-confirm-spark-camera">{ui("Continue to camera")} <ArrowRight aria-hidden="true" /></button>
              <button type="button" onClick={chooseMediaInstead} className="nia-spark-camera__consent-secondary" data-testid="button-choose-media-instead">{ui("Choose media instead")} <ImagePlus aria-hidden="true" /></button>
            </section>
          </div>
        )}
        {phase === "preview" && file && previewUrl && (file.type.startsWith("video/")
          ? <>
            <video ref={previewVideoRef} key={previewUrl} src={previewUrl} playsInline controls preload="auto" onPlay={() => { setError(""); setPreviewPlaying(true); }} onPause={() => setPreviewPlaying(false)} onEnded={() => setPreviewPlaying(false)} onError={(event) => { const video = event.currentTarget; if (video.error?.code === 1 || !previewUrlRef.current || (video.currentSrc && video.currentSrc !== previewUrlRef.current)) return; setError("The recorded clip preview could not be loaded. Retake it or choose another video."); }} className="h-full w-full bg-black object-contain" aria-label={ui("Recorded Spark video preview")} data-testid="video-spark-recorded-preview" />
            {!previewPlaying && <button type="button" onClick={togglePreviewPlayback} aria-label={ui("Play recording")} className="absolute left-1/2 top-1/2 z-10 grid h-16 w-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-[#e5c66b] text-[#193c3b]" data-testid="button-play-spark-preview"><Play aria-hidden="true" className="h-7 w-7" /></button>}
          </>
          : <img src={previewUrl} alt="Captured Spark photo preview" className="h-full w-full object-contain" />)}
        {(phase === "recording" || phase === "paused") && clipSecondsLeft <= 10 && <span className="pointer-events-none absolute inset-0 z-10 grid place-items-center text-8xl font-bold text-[#e5c66b]" role="timer" aria-label={`${clipSecondsLeft} seconds left`} data-testid="status-spark-clip-countdown">{clipSecondsLeft}</span>}
        {phase === "countdown" && <span className="absolute inset-0 z-10 grid place-items-center text-8xl font-bold text-[#e5c66b]" aria-live="assertive">{countdown}</span>}
      </div>

      {overFamilyStory && <p className="nia-spark-camera__family" data-testid="status-spark-family-story-length">{ui("Family Story length — you can archive this")}</p>}

      {phase !== "preview" && <div className="nia-spark-camera__side">
        <button type="button" className="nia-spark-camera__glass" aria-label={ui(`Switch to ${facingMode === "environment" ? "front" : "back"} camera`)} disabled={cameraSwitching || phase !== "camera"} onClick={() => void flipCamera()} data-testid="button-flip-spark-camera"><SwitchCamera aria-hidden="true" className="h-5 w-5" /></button>
        {torchSupported && <button type="button" onClick={() => void toggleTorch()} disabled={cameraSwitching} aria-label={ui(torchOn ? "Turn torch off" : "Turn torch on")} aria-pressed={torchOn} className="nia-spark-camera__glass" data-testid="button-toggle-spark-torch"><Flashlight aria-hidden="true" className="h-5 w-5" /></button>}
        <button type="button" className="nia-spark-camera__glass" aria-label={ui("Countdown")} aria-pressed={countdownEnabled} onClick={() => setCountdownEnabled((value) => !value)} data-testid="input-spark-countdown"><Timer aria-hidden="true" className="h-5 w-5" /></button>
        {allowText && <button type="button" className="nia-spark-camera__glass" onClick={onText} data-testid="button-spark-camera-text" aria-label={ui("Start with text")}><Type aria-hidden="true" className="h-5 w-5" /></button>}
      </div>}

      <div className="nia-spark-camera__dock absolute inset-x-0 bottom-0 z-10 px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        <p className="sr-only" aria-live="polite" data-testid="status-spark-camera">{phase === "recording" ? `${ui("Recording")} · ` : phase === "paused" ? `${ui("Recording paused")} · ` : ""}{statusText}</p>
        {phase === "preview" && clips.length > 0 && <ol className="mb-3 flex gap-2 overflow-x-auto" aria-label={ui("Recorded Spark clip sequence")}>
          {clips.map((clip, index) => <li key={`${clip.name}-${index}`} className={`shrink-0 rounded-lg border px-3 py-1 text-xs ${clip === file ? "border-[#00cfff] bg-[#00cfff]/15" : "border-white/20"}`} aria-current={clip === file ? "step" : undefined} data-testid={`item-spark-clip-${index}`}>
            {ui(clip.type.startsWith("video/") ? "Video" : "Photo")} {index + 1}
          </li>)}
        </ol>}
         {error && <p className="mb-2 text-sm text-rose-300" role="alert" data-testid="error-spark-camera">{ui(error)}</p>}
        {micUnavailable && phase !== "preview" && <p className="mb-2 text-center text-xs text-white/75" role="status" data-testid="status-spark-microphone">{ui("Microphone unavailable — video will record without sound.")}</p>}
        {phase === "idle" && (cameraRequesting
          ? <p role="status" aria-live="polite" className="mb-3 text-center text-sm text-white/80">{ui("Opening camera…")}</p>
          : error && <button type="button" onClick={openCameraSetup} className="mb-3 rounded-full px-5 py-3 font-bold" data-testid="button-retry-spark-camera">{ui("Try camera again")}</button>)}
        {!singleVideo && (phase === "camera" || phase === "idle") && (
          <div className="mb-4 flex justify-center gap-6 text-xs font-bold uppercase tracking-[0.16em]">
            <button type="button" onClick={() => setCaptureMode("video")} aria-pressed={captureMode === "video"} className={`min-h-11 px-3 ${captureMode === "video" ? "text-[#e5c66b]" : "text-white/70"}`}>{ui("Video")}</button>
            <button type="button" onClick={() => setCaptureMode("photo")} aria-pressed={captureMode === "photo"} className={`min-h-11 px-3 ${captureMode === "photo" ? "text-[#e5c66b]" : "text-white/70"}`}>{ui("Photo")}</button>
          </div>
        )}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center">
          <div className="flex items-center gap-2">
            <button type="button" className="nia-spark-camera__gallery-choice" onClick={onGallery} data-testid="button-spark-camera-gallery" aria-label={ui("Choose media from this device")}><span><ImagePlus aria-hidden="true" className="h-5 w-5" /></span><span>{ui("Choose media")}<small>{ui("From this device")}</small></span></button>
          </div>
          <div className="flex flex-col items-center gap-2">
            {phase === "idle" && <button ref={shutterButtonRef} type="button" onClick={handleShutter} disabled={cameraRequesting} aria-label={ui("Set up Spark camera")} className="nia-spark-camera__record nia-spark-camera__record--setup" data-testid="button-setup-spark-camera"><Camera aria-hidden="true" className="h-6 w-6" /></button>}
            {phase === "camera" && captureMode === "photo" && <button type="button" onClick={handleShutter} disabled={cameraSwitching || clips.length >= maxItems} aria-label={ui("Capture Spark photo")} className="nia-spark-camera__record" data-testid="button-capture-spark-photo"><i /></button>}
            {phase === "camera" && captureMode === "video" && <button type="button" onClick={handleShutter} disabled={cameraSwitching || recordedVideoMs >= maxRecordingMs || clips.length >= maxItems} aria-label={ui("Record Spark video")} className="nia-spark-camera__record" data-testid="button-record-spark-video"><i /></button>}
            {(phase === "recording" || phase === "paused") && (
              <div className="flex items-center gap-3">
                <button type="button" onClick={phase === "recording" ? pause : resume} aria-label={ui(phase === "recording" ? "Pause recording" : "Resume recording")} className="nia-spark-camera__glass" data-testid={phase === "recording" ? "button-pause-spark-camera" : "button-resume-spark-camera"}>{phase === "recording" ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}</button>
                <button type="button" onClick={finish} aria-label={ui("Finish recording")} className="nia-spark-camera__record nia-spark-camera__record--live" data-testid="button-finish-spark-camera"><i /></button>
              </div>
            )}
            {phase === "countdown" && <button type="button" onClick={() => { clearCountdown(); setPhase("camera"); }} className="inline-flex min-h-11 items-center rounded-full bg-[#08182b]/80 px-4 py-2 font-bold" data-testid="button-cancel-spark-countdown">{ui("Cancel countdown")}</button>}
            {phase === "preview" && file && (
              <div className="flex flex-wrap justify-center gap-2">
                {file.type.startsWith("video/") && <button type="button" onClick={togglePreviewPlayback} aria-label={ui(previewPlaying ? "Pause recording" : "Play recording")} className="inline-flex min-h-11 items-center rounded-full bg-[#00cfff] px-4 py-2 text-sm font-extrabold text-[#08182b]" data-testid="button-play-spark-preview-dock">{previewPlaying ? <Pause aria-hidden="true" className="mr-1 inline h-4 w-4" /> : <Play aria-hidden="true" className="mr-1 inline h-4 w-4" />}{ui(previewPlaying ? "Pause" : "Play")}</button>}
                <button type="button" onClick={retake} aria-label={ui(`Retake Spark ${file.type.startsWith("video/") ? "video" : "photo"}`)} className="inline-flex min-h-11 items-center rounded-full border border-white/30 px-4 py-2 text-sm font-bold" data-testid="button-retake-spark-camera"><RotateCcw aria-hidden="true" className="mr-1 inline h-4 w-4" /> {ui("Retake")}</button>
                {clips.length < maxItems && recordedVideoMs < maxRecordingMs && <button type="button" onClick={recordAnother} className="inline-flex min-h-11 items-center rounded-full border border-[#00cfff] px-4 py-2 text-sm font-bold text-[#00cfff]" data-testid="button-record-another-spark-clip">{ui("Add another clip")}</button>}
              </div>
            )}
          </div>
          <div />
        </div>
      </div>
    </div>
  </div>;
}