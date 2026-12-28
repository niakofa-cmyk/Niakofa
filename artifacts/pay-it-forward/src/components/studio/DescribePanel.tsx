import { useEffect, useRef, useState } from "react";
import { validateMomentStudioWebVtt } from "../community/moment-studio-accessibility";
import { ALT_TEXT_MAX } from "./studio-accessibility";
import { formatClock } from "./studio-media";
import type { StudioItem } from "./studio-policy";
import { k, useBasics } from "@/lib/basics";

type Props = {
  item: StudioItem;
  position: number;
  url: string;
  /** Moments need a description; Exchange Sparks and private Family copies do not. */
  altRequired: boolean;
  onAlt: (text: string) => void;
  onCaptions: (vtt: string) => void;
  onCover: (timeMs: number) => void;
  onClose: () => void;
  translate?: (source: string, values?: Record<string, string | number>) => string;
};

/** Description, captions and cover frame for one item — a drawer over the preview, so the work stays in view. */
export function DescribePanel({ item, position, url, altRequired, onAlt, onCaptions, onCover, onClose, translate }: Props) {
  const tx = useBasics();
  const ui = translate ?? ((source: string, values?: Record<string, string | number>) => tx(k(source), values));
  const alt = item.altText ?? "";
  const vtt = item.captionsVtt ?? "";
  const vttProblem = item.kind === "video" && vtt.trim() ? validateMomentStudioWebVtt(vtt.trim(), item.durationMs) : null;
  const altRef = useRef<HTMLTextAreaElement>(null);
  const coverVideo = useRef<HTMLVideoElement>(null);
  const [coverPct, setCoverPct] = useState(() => (item.durationMs ? Math.min(100, (item.coverTimeMs / item.durationMs) * 100) : 0));
  useEffect(() => { altRef.current?.focus(); }, [item.id]);
  useEffect(() => { const v = coverVideo.current; if (v && Number.isFinite(item.coverTimeMs)) v.currentTime = item.coverTimeMs / 1000; }, [item.coverTimeMs]);
  const label = ui("{{kind}} {{number}}", {
    kind: ui(item.kind === "video" ? "Video" : "Photo"),
    number: position,
  });

  return (
    <section className="nk-studio__describe" role="group" aria-label={ui("Details for {{label}}", { label })}>
      <header><h2>{ui("Details · {{label}}", { label })}</h2><button type="button" className="nk-studio__pill" onClick={onClose}>{ui("Done")}</button></header>
      <label className="nk-studio__field">
        <span>{ui("Description")}{altRequired ? ` ${ui("(required)")}` : ""}</span>
        <textarea ref={altRef} value={alt} maxLength={ALT_TEXT_MAX} rows={3} aria-required={altRequired} aria-invalid={altRequired && !alt.trim()}
          placeholder={ui(item.kind === "video" ? "What happens in this video?" : "What is in this photo?")} onChange={(e) => onAlt(e.target.value)} />
        <small>{ui("{{length}}/{{maximum}} · Read aloud to people using screen readers.", { length: alt.length, maximum: ALT_TEXT_MAX })}</small>
      </label>
      {item.kind === "video" && (
        <>
          <label className="nk-studio__field">
            <span>{ui("Cover frame · {{time}}", { time: formatClock(item.coverTimeMs) })}</span>
            <div className="nk-studio__cover">
              <video ref={coverVideo} src={url} muted playsInline preload="metadata" aria-hidden="true" />
              <input type="range" min={0} max={100} step={0.5} value={coverPct} aria-label={ui("Cover frame position")} disabled={!item.durationMs}
                onChange={(e) => { const pct = Number(e.target.value); setCoverPct(pct); onCover(Math.round(((item.durationMs ?? 0) * pct) / 100)); }} />
            </div>
          </label>
          <label className="nk-studio__field">
            <span>{ui("Captions (optional, WebVTT)")}</span>
            <textarea value={vtt} rows={4} spellCheck={false} aria-invalid={Boolean(vttProblem)} placeholder={ui("WEBVTT\n\n00:00.000 --> 00:02.000\nHello!")} onChange={(e) => onCaptions(e.target.value)} />
            {vttProblem && <small role="alert" className="is-error">{ui(vttProblem)}</small>}
          </label>
        </>
      )}
    </section>
  );
}
