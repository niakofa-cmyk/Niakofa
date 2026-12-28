import {
  AtSign,
  ArrowLeft,
  ArrowRight,
  Brush,
  Camera,
  ChevronLeft,
  Heart,
  ImagePlus,
  Layers3,
  MoreHorizontal,
  Music2,
  Play,
  Search,
  Send,
  Settings2,
  Share2,
  Sparkles,
  Sticker,
  Type,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import "./community-story-visual.css";

export type StoryVisualAuthor = {
  id: number;
  name: string;
  avatarUrl?: string | null;
  seen?: boolean;
  contextLabel?: string;
};

export type StoryVisualTool =
  | "music"
  | "templates"
  | "draw"
  | "stickers"
  | "text"
  | "effects"
  | "mention";

export function StoryVisualRail({
  authors,
  onCreate,
  onOpen,
  emptyLabel = "Be the first neighbor to share a Spark.",
  loading = false,
  ui = (source: string) => source,
}: {
  authors: StoryVisualAuthor[];
  onCreate: () => void;
  onOpen: (authorIndex: number) => void;
  emptyLabel?: string;
  loading?: boolean;
  ui?: (source: string) => string;
}) {
  return (
    <section className="nia-story-rail" aria-label={ui("Community Moments")}>
      <div className="nia-story-rail__header">
        <div>
          <p className="nia-story-kicker">{ui("Moments")}</p>
          <h2>{ui("Share what is happening now.")}</h2>
        </div>
        <button className="nia-story-pill" type="button" onClick={onCreate}>
          <Camera size={16} />
          {ui("Create Spark")}
        </button>
      </div>

      <div className="nia-story-scroller">
        <button
          className="nia-story-author nia-story-author--create"
          type="button"
          onClick={onCreate}
          aria-label={ui("Create a Spark")}
        >
          <span className="nia-story-avatar nia-story-avatar--create">
            <Camera size={22} />
          </span>
          <span>{ui("Create Spark")}</span>
        </button>

        {authors.map((author, index) => (
          <button
            className="nia-story-author"
            type="button"
            key={author.id}
            onClick={() => onOpen(index)}
            aria-label={ui("Open {{name}}'s Sparks").replace("{{name}}", author.name)}
          >
            <span
              className={[
                "nia-story-avatar",
                author.seen ? "nia-story-avatar--seen" : "nia-story-avatar--unseen",
              ].join(" ")}
            >
              {author.avatarUrl ? (
                <img src={author.avatarUrl} alt="" />
              ) : (
                <span aria-hidden="true">{author.name.slice(0, 1).toUpperCase()}</span>
              )}
            </span>
            <span className="nia-story-author__name">{author.name}</span>
            {author.contextLabel && (
              <span className="nia-story-author__context">{author.contextLabel}</span>
            )}
          </button>
        ))}
        {loading ? (
          <div className="nia-story-rail__skeleton" role="status" aria-label={ui("Loading Moments")}><span /><span /><span /><span /></div>
        ) : !authors.length ? (
          <p className="nia-story-rail__empty">{emptyLabel}</p>
        ) : null}
      </div>
    </section>
  );
}

export function StoryViewerChrome({
  author,
  progress,
  onPrevious,
  onNext,
  onClose,
  onMore,
  onReact,
  onReply,
  onShare,
  onSwipe,
  onHoldChange,
  children,
  replyPlaceholder = "Reply to this Spark…",
  replyDisabled = false,
  ui = (source: string) => source,
}: {
  author: StoryVisualAuthor;
  progress: number;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  onMore: () => void;
  onReact: () => void;
  onReply: (value: string) => void;
  onShare: () => void;
  onSwipe?: (direction: "next" | "previous" | "close") => void;
  onHoldChange?: (paused: boolean) => void;
  children: ReactNode;
  replyPlaceholder?: string;
  replyDisabled?: boolean;
  ui?: (source: string) => string;
}) {
  return (
    <div className="nia-story-viewer">
      <div className="nia-story-viewer__progress" aria-label={ui("Spark progress")}>
        <span style={{ width: `${Math.max(0, Math.min(100, progress * 100))}%` }} />
      </div>

      <header className="nia-story-viewer__top">
        <button className="nia-story-icon" type="button" onClick={onPrevious} aria-label={ui("Previous Spark")}>
          <ChevronLeft size={21} />
        </button>
        <div className="nia-story-viewer__identity">
          <span className="nia-story-viewer__avatar">
            {author.avatarUrl ? <img src={author.avatarUrl} alt="" /> : author.name.slice(0, 1)}
          </span>
          <span>
            <strong>{author.name}</strong>
            {author.contextLabel && <small>{author.contextLabel}</small>}
          </span>
        </div>
        <div className="nia-story-viewer__actions">
          <button className="nia-story-icon" type="button" onClick={onMore} aria-label={ui("Spark options")}>
            <MoreHorizontal size={21} />
          </button>
          <button className="nia-story-icon" type="button" onClick={onClose} aria-label={ui("Close Spark")}>
            <X size={22} />
          </button>
        </div>
      </header>

      <button className="nia-story-viewer__tap nia-story-viewer__tap--left" type="button" onClick={onPrevious} aria-label={ui("Previous frame")} />
      <div
        className="nia-story-viewer__media"
        onPointerDown={(event) => {
          if (!onSwipe && !onHoldChange) return;
          const target = event.currentTarget;
          const startX = event.clientX;
          const startY = event.clientY;
          let held = false;
          const holdTimer = window.setTimeout(() => {
            held = true;
            onHoldChange?.(true);
          }, 220);
          const finish = (endX: number, endY: number) => {
            window.clearTimeout(holdTimer);
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", cancel);
            if (held) {
              onHoldChange?.(false);
              return;
            }
            const deltaX = endX - startX;
            const deltaY = endY - startY;
            if (Math.abs(deltaY) > Math.abs(deltaX) && deltaY > 70) {
              onSwipe?.("close");
            } else if (Math.abs(deltaX) > 70) {
              onSwipe?.(deltaX < 0 ? "next" : "previous");
            }
          };
          const move = (moveEvent: PointerEvent) => {
            if (Math.abs(moveEvent.clientX - startX) > 12 || Math.abs(moveEvent.clientY - startY) > 12) {
              window.clearTimeout(holdTimer);
            }
          };
          const up = (upEvent: PointerEvent) => finish(upEvent.clientX, upEvent.clientY);
          const cancel = () => finish(startX, startY);
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
          window.addEventListener("pointercancel", cancel);
          target.setPointerCapture?.(event.pointerId);
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        {children}
      </div>
      <button className="nia-story-viewer__tap nia-story-viewer__tap--right" type="button" onClick={onNext} aria-label={ui("Next frame")} />

      <div className="nia-story-viewer__scrim" aria-hidden="true" />

      <footer className="nia-story-viewer__bottom">
        <div className="nia-story-viewer__reactions">
          <button type="button" className="nia-story-round" onClick={onReact} aria-label={ui("React to Spark")}><Heart size={20} /></button>
          <button type="button" className="nia-story-round" onClick={onShare} aria-label={ui("Share Spark")}><Share2 size={18} /></button>
        </div>
        <form
          className="nia-story-reply"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const input = form.elements.namedItem("reply") as HTMLInputElement | null;
            const value = input?.value.trim() ?? "";
            if (!value) return;
            onReply(value);
            if (input) input.value = "";
          }}
        >
          <input name="reply" placeholder={ui(replyPlaceholder)} aria-label={ui("Reply to Spark")} disabled={replyDisabled} />
          <button type="submit" aria-label={ui("Send reply")} disabled={replyDisabled}><Send size={18} /></button>
        </form>
      </footer>
    </div>
  );
}

export function SparkComposerChrome({
  preview,
  tools,
  activeTool,
  onTool,
  onClose,
  onSettings,
  onGallery,
  onCamera,
  onPublish,
  publishing,
  galleryCount,
  step,
  onStep,
  canContinue,
  allowText = true,
  sourceContext,
  sourceText = "",
  onSourceTextChange,
  children,
  ui = (source: string) => source,
}: {
  preview: ReactNode;
  tools: Array<{ key: StoryVisualTool; label: string; icon?: ReactNode }>;
  activeTool: StoryVisualTool | null;
  onTool: (tool: StoryVisualTool) => void;
  onClose: () => void;
  onSettings: () => void;
  onGallery: () => void;
  onCamera: () => void;
  onPublish: () => void;
  publishing?: boolean;
  galleryCount?: number;
  step: "source" | "edit" | "destination";
  onStep: (step: "source" | "edit" | "destination") => void;
  canContinue: boolean;
  allowText?: boolean;
  sourceContext?: string;
  sourceText?: string;
  onSourceTextChange?: (value: string) => void;
  children?: ReactNode;
  ui?: (source: string) => string;
}) {
  const steps = [
    { key: "source", label: ui("Start") },
    { key: "edit", label: ui("Make it yours") },
    { key: "destination", label: ui("Audience") },
  ] as const;
  const activeStep = steps.findIndex((item) => item.key === step);

  return (
    <div className={`nia-story-composer nia-story-composer--${step}`} role="dialog" aria-modal="true" aria-label={ui("Create a Spark")}>
      <header className="nia-story-composer__header">
        <button className="nia-story-icon nia-story-icon--light" type="button" onClick={step === "destination" ? () => onStep("edit") : onClose} aria-label={ui(step === "destination" ? "Go back to editing" : "Close Spark creator")}>
          {step === "destination" ? <ArrowLeft size={21} /> : <X size={22} />}
        </button>
        <span className="nia-story-composer__mark" aria-hidden="true">N</span>
        <div className="nia-story-composer__title">
          <strong>{ui("Spark Studio")}</strong>
          <span>{ui(step === "source" ? "Create a moment for your neighbors" : step === "edit" ? "Shape your moment" : "Choose who can see it")}</span>
        </div>
        <ol className="nia-story-composer__steps" aria-label={ui("Spark creation steps")}>
          {steps.map((item, index) => (
            <li key={item.key} className={[
              "nia-story-composer__step",
              index === activeStep ? "nia-story-composer__step--current" : "",
              index < activeStep ? "nia-story-composer__step--done" : "",
            ].filter(Boolean).join(" ")} aria-current={index === activeStep ? "step" : undefined}>
              <span>{index + 1}</span><small>{item.label}</small>
            </li>
          ))}
        </ol>
        {step === "edit"
          ? <button className="nia-story-composer__audience-link" type="button" onClick={onSettings}>{ui("Audience")} <Settings2 size={16} /></button>
          : <span className="nia-story-header-end" aria-hidden="true" />}
      </header>
      {step === "source" ? (
        <main className="nia-story-source">
          <div className="nia-story-source__intro">
            <p className="nia-story-kicker">{ui(sourceContext ? "A moment for your neighbors" : "Your community, in the moment")}</p>
            <h2>{sourceContext ? <> {ui("Add a video")}<br /><em>{ui("response.")}</em></> : <> {ui("Start with what")}<br /><em>{ui("you have.")}</em></>}</h2>
            <p>{sourceContext ?? ui("Choose a photo, a video, or a few words. Your camera stays off until you choose to use it.")}</p>
          </div>
          <div className="nia-story-source__choices">
            <button type="button" onClick={onCamera} className="nia-story-source__choice nia-story-source__choice--featured" data-testid="button-spark-camera">
              <span><Camera size={22} /></span><strong>{ui("Take a photo or video")}</strong><small>{ui("Use your camera when you’re ready")}</small><ArrowRight size={18} />
            </button>
            <button type="button" onClick={onGallery} className="nia-story-source__choice" data-testid="button-spark-gallery">
              <span><ImagePlus size={22} /></span><strong>{ui(sourceContext ? "Choose a video" : "Choose from your device")}</strong><small>{ui(sourceContext ? "Select a video response" : "Add photos or videos in your chosen order")}</small><ArrowRight size={18} />
            </button>
            {allowText && <button type="button" onClick={() => document.getElementById("spark-source-words")?.focus()} className="nia-story-source__choice" data-testid="button-spark-text">
              <span><Type size={22} /></span><strong>{ui("Start with words")}</strong><small>{ui("A note for your neighbors")}</small><ArrowRight size={18} />
            </button>}
          </div>
          {allowText && <div className="nia-story-source__word-start">
            <label htmlFor="spark-source-words">{ui("Or write a few words")}</label>
            <div className="nia-story-source__word-row">
              <input id="spark-source-words" type="text" value={sourceText} onChange={(event) => onSourceTextChange?.(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter" && sourceText.trim()) onStep("edit"); }} placeholder={ui("A few words for your neighbors…")} />
              <button type="button" onClick={() => onStep("edit")} disabled={!sourceText.trim()} data-testid="button-spark-start-with-words">{ui("Continue")} <ArrowRight size={16} /></button>
            </div>
          </div>}
          {galleryCount ? <button type="button" className="nia-story-source__resume" onClick={() => onStep("edit")} data-testid="button-spark-resume-selection">Continue with {galleryCount} selected item{galleryCount === 1 ? "" : "s"} <ArrowRight size={17} /></button> : null}
          <p className="nia-story-source__foot">{ui("You’ll choose your audience before publishing.")}</p>
        </main>
      ) : (
        <>
          <div className={`nia-story-composer__workspace nia-story-composer__workspace--${step}`}>
            {step === "edit" && <section className="nia-story-composer__media-column" aria-label="Spark media preview">
              <div className="nia-story-composer__canvas">
                <div className="nia-story-composer__preview-heading"><strong>{ui("Preview")}</strong><small>{ui("Arrange and edit your moment")}</small></div>
                <div className="nia-story-composer__preview-stage">{preview}</div>
              </div>
              <div className="nia-story-composer__gallery-actions">
                <button type="button" className="nia-story-gallery-button" onClick={onGallery}><ImagePlus size={17} /> {ui("Media")} {galleryCount ? `(${galleryCount})` : ""}</button>
                <button type="button" className="nia-story-gallery-button" onClick={onCamera}><Camera size={17} /> {ui("Camera")}</button>
              </div>
            </section>}
            {children && <section className="nia-story-composer__details" aria-label={ui(step === "edit" ? "Spark details and editing controls" : "Spark audience and publishing settings")}>{children}</section>}
            {step === "edit" && <nav className="nia-story-tool-dock" aria-label={ui("Spark editing tools")}>{tools.map((tool) => (
              <button key={tool.key} type="button" className={activeTool === tool.key ? "nia-story-tool nia-story-tool--active" : "nia-story-tool"} onClick={() => onTool(tool.key)} aria-pressed={activeTool === tool.key}><span>{tool.icon}</span><small>{ui(tool.label)}</small></button>
            ))}</nav>}
          </div>
          <footer className="nia-story-composer__footer">
            <span>{ui(step === "edit" ? "Make it yours" : "Ready for your neighbors?")}</span>
            <button type="button" className="nia-story-publish" onClick={step === "edit" ? () => onStep("destination") : onPublish} disabled={publishing || (step === "edit" && !canContinue)} aria-live="polite" data-testid="button-spark-continue">
              {ui(publishing ? "Publishing…" : step === "edit" ? "Choose audience" : "Publish Spark")} {!publishing && <ArrowRight size={18} />}
            </button>
          </footer>
        </>
      )}
    </div>
  );
}

export function StoryGalleryChrome({
  thumbnails,
  selected,
  onSelect,
  onMultiple,
  onClose,
  onCamera,
  onChooseFiles,
  onDone,
  ui = (source: string) => source,
}: {
  thumbnails: Array<{ id: string | number; src: string; type?: "photo" | "video" }>;
  selected: Array<string | number>;
  onSelect: (id: string | number) => void;
  onMultiple: () => void;
  onClose: () => void;
  onCamera?: () => void;
  onChooseFiles?: () => void;
  onDone?: () => void;
  ui?: (source: string) => string;
}) {
  return (
    <div className="nia-story-gallery">
      <header className="nia-story-gallery__header">
        <button className="nia-story-icon nia-story-icon--light" type="button" onClick={onClose} aria-label={ui("Close gallery")}>
          <X size={23} />
        </button>
        <div>
          <strong>{ui("Your media")}</strong>
          <span>{selected.length ? ui("{{count}} selected for your Spark").replace("{{count}}", String(selected.length)) : ui("Choose Spark media")}</span>
        </div>
        <div className="nia-story-gallery__header-actions">
          <button type="button" className="nia-story-multiple" onClick={onMultiple}>
            {ui("Select multiple")}
          </button>
          {onChooseFiles && <button type="button" className="nia-story-multiple" onClick={onChooseFiles}>{ui("Add media")}</button>}
        </div>
      </header>

       {!thumbnails.length && <div className="nia-story-gallery__empty"><ImagePlus size={32} /><strong>{ui("No media selected yet")}</strong><p>{ui("Choose photos or videos from your device. Niakofa cannot browse your camera roll until you pick them.")}</p><button type="button" onClick={onChooseFiles}>{ui("Choose from device")}</button></div>}
       <div className="nia-story-gallery__grid">
        {thumbnails.map((item) => {
          const index = selected.indexOf(item.id);
          const isSelected = index >= 0;
          return (
            <button
              key={item.id}
              type="button"
              className="nia-story-gallery__item"
              onClick={() => onSelect(item.id)}
                aria-label={ui(`${isSelected ? "Remove" : "Select"} media {{number}}`).replace("{{number}}", String(Number(item.id) + 1))}
            >
              {item.type === "video" ? (
                <video src={item.src} muted playsInline preload="metadata" aria-hidden="true" />
              ) : (
                <img src={item.src} alt="" />
              )}
              {item.type === "video" && <span className="nia-story-gallery__video"><Play size={13} fill="currentColor" /></span>}
              {isSelected && <span className="nia-story-gallery__selected">{index + 1}</span>}
            </button>
          );
        })}
      </div>
      {(onCamera || onDone) && (
        <footer className="nia-story-gallery__footer">
          {onCamera && <button type="button" className="nia-story-gallery__footer-button" onClick={onCamera}><Camera size={18} /> {ui("Camera")}</button>}
           {onDone && <button type="button" className="nia-story-gallery__footer-button nia-story-gallery__footer-button--primary" onClick={onDone}>{ui("Continue")}{selected.length ? ` (${selected.length})` : ""}</button>}
        </footer>
      )}
    </div>
  );
}

export function StoryMusicChrome({
  query,
  onQuery,
  tab,
  onTab,
  tracks,
  onPlay,
}: {
  query: string;
  onQuery: (value: string) => void;
  tab: "for-you" | "trending";
  onTab: (tab: "for-you" | "trending") => void;
  tracks: Array<{ id: string | number; title: string; artist: string; artwork?: string; explicit?: boolean }>;
  onPlay: (id: string | number) => void;
}) {
  return (
    <section className="nia-story-music" aria-label="Spark music">
      <div className="nia-story-music__search">
        <Search size={18} />
        <input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Search music" />
      </div>
      <div className="nia-story-music__tabs">
        <button className={tab === "for-you" ? "active" : ""} type="button" onClick={() => onTab("for-you")}>For you</button>
        <button className={tab === "trending" ? "active" : ""} type="button" onClick={() => onTab("trending")}>Trending</button>
      </div>
      <div className="nia-story-music__list">
        {tracks.map((track) => (
          <button className="nia-story-music__track" type="button" key={track.id} onClick={() => onPlay(track.id)}>
            <span className="nia-story-music__art">
              {track.artwork ? <img src={track.artwork} alt="" /> : <Music2 size={20} />}
            </span>
            <span className="nia-story-music__meta">
              <strong>{track.title}</strong>
              <small>{track.artist}{track.explicit ? " · E" : ""}</small>
            </span>
            <Play size={18} />
          </button>
        ))}
      </div>
    </section>
  );
}

export function StoryToolIcons() {
  return (
    <>
      <Music2 size={22} />
      <Layers3 size={22} />
      <Brush size={22} />
      <Sticker size={22} />
      <Type size={22} />
      <Sparkles size={22} />
      <AtSign size={22} />
    </>
  );
}
