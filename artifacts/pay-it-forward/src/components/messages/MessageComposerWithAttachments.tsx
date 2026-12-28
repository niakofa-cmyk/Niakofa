import { useRef, useState } from "react";
import { FileImage, FileText, Link2, Loader2, MapPinned, Paperclip, Send, Sparkles, X } from "lucide-react";
import { k, useBasics } from "@/lib/basics";

export type PendingAttachment = {
  data_url: string;
  original_name: string;
  alt_text?: string;
  mime_type?: string;
};

export type PendingContext =
  | { type: "link"; url: string; label: string }
  | { type: "location"; latitude: number; longitude: number; label: string }
  | { type: "story"; story_id: number; label: string };

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ATTACHMENTS = 5;
const ACCEPTED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "application/pdf",
]);

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read this file."));
    reader.readAsDataURL(file);
  });
}

export function MessageComposerWithAttachments(props: {
  body: string;
  attachments: PendingAttachment[];
  contexts: PendingContext[];
  working: boolean;
  onBodyChange: (value: string) => void;
  onAttachmentsChange: (value: PendingAttachment[]) => void;
  onContextsChange: (value: PendingContext[]) => void;
  onSend: () => void;
}) {
  const tx = useBasics();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function addFiles(files: FileList | null) {
    if (!files) return;
    setError(null);
    const next = [...props.attachments];

    for (const file of Array.from(files)) {
      if (next.length >= MAX_ATTACHMENTS) {
        setError(tx(k("You can attach up to {{count}} files per message."), { count: MAX_ATTACHMENTS }));
        break;
      }
      if (!ACCEPTED_TYPES.has(file.type)) {
        setError(tx(k("{{file}} is not a supported attachment type."), { file: file.name }));
        continue;
      }
      if (file.size > MAX_BYTES) {
        setError(tx(k("{{file}} is larger than 5 MB."), { file: file.name }));
        continue;
      }
      try {
        next.push({
          data_url: await readAsDataUrl(file),
          original_name: file.name,
          mime_type: file.type,
        });
      } catch {
        setError(tx(k("Could not read {{file}}."), { file: file.name }));
      }
    }
    props.onAttachmentsChange(next);
    if (inputRef.current) inputRef.current.value = "";
  }

  function addLink() {
    const rawUrl = window.prompt(tx(k("Paste a link to share")));
    if (!rawUrl?.trim()) return;
    try {
      const url = new URL(rawUrl.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported protocol");
      if (props.attachments.length + props.contexts.length >= MAX_ATTACHMENTS) {
        setError(tx(k("You can attach up to {{count}} items per message."), { count: MAX_ATTACHMENTS }));
        return;
      }
      const label = window.prompt(tx(k("Link label (optional)")), url.hostname) || url.hostname;
      props.onContextsChange([...props.contexts, { type: "link", url: url.toString(), label: label.trim().slice(0, 255) || url.hostname }]);
      setError(null);
    } catch {
      setError(tx(k("Enter a valid HTTP or HTTPS link.")));
    }
  }

  function addLocation() {
    if (!navigator.geolocation) {
      setError(tx(k("Location sharing is not available in this browser.")));
      return;
    }
    if (props.attachments.length + props.contexts.length >= MAX_ATTACHMENTS) {
      setError(tx(k("You can attach up to {{count}} items per message."), { count: MAX_ATTACHMENTS }));
      return;
    }
    setError(null);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const label = window.prompt(tx(k("Location label (optional)")), tx(k("Shared location"))) || tx(k("Shared location"));
        props.onContextsChange([...props.contexts, {
          type: "location",
          latitude: Number(coords.latitude.toFixed(6)),
          longitude: Number(coords.longitude.toFixed(6)),
          label: label.trim().slice(0, 255) || tx(k("Shared location")),
        }]);
      },
      () => setError(tx(k("Location permission was not granted."))),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  const canSend = !props.working && (props.body.trim().length > 0 || props.attachments.length > 0 || props.contexts.length > 0);

  return (
    <form
      className="flex shrink-0 flex-col gap-2 border-t border-border bg-card/95 p-3 backdrop-blur supports-[padding:max(0px)]:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      aria-busy={props.working}
      onSubmit={(event) => { event.preventDefault(); if (canSend) props.onSend(); }}
    >
      {props.attachments.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label={tx(k("Pending attachments"))}>
          {props.attachments.map((file, index) => (
            <div key={`${file.original_name}-${index}`} className="flex max-w-full items-center gap-2 rounded-xl border border-border px-2 py-1.5 text-xs">
              {file.mime_type?.startsWith("image/") ? <FileImage className="h-3.5 w-3.5 shrink-0" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}
              <span className="max-w-40 truncate">{file.original_name}</span>
              <button
                type="button"
                onClick={() => props.onAttachmentsChange(props.attachments.filter((_, itemIndex) => itemIndex !== index))}
                aria-label={tx(k("Remove {{name}}"), { name: file.original_name })}
                className="rounded p-1 hover:bg-muted"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      {props.contexts.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label={tx(k("Pending shared context"))}>
          {props.contexts.map((context, index) => (
            <div key={`${context.type}-${index}`} className="flex max-w-full items-center gap-2 rounded-xl border border-primary/20 bg-primary/5 px-2 py-1.5 text-xs text-primary">
              {context.type === "link" ? <Link2 className="h-3.5 w-3.5 shrink-0" /> : context.type === "location" ? <MapPinned className="h-3.5 w-3.5 shrink-0" /> : <Sparkles className="h-3.5 w-3.5 shrink-0" />}
              <span className="max-w-40 truncate">{context.label}</span>
              <button type="button" onClick={() => props.onContextsChange(props.contexts.filter((_, itemIndex) => itemIndex !== index))} aria-label={tx(k("Remove {{name}}"), { name: context.label })} className="rounded p-1 hover:bg-muted">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {error && <p role="alert" aria-live="assertive" className="text-xs text-destructive">{error}</p>}

      <div className="flex items-end gap-2">
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={[...ACCEPTED_TYPES].join(",")}
          className="sr-only"
          onChange={(event) => void addFiles(event.target.files)}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={props.working || props.attachments.length >= MAX_ATTACHMENTS}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-border disabled:opacity-50"
          aria-label={tx(k("Add attachment"))}
        >
          <Paperclip className="h-4 w-4" />
        </button>
        <button type="button" onClick={addLink} disabled={props.working} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted disabled:opacity-50" aria-label={tx(k("Share a link"))}>
          <Link2 className="h-4 w-4" />
        </button>
        <button type="button" onClick={addLocation} disabled={props.working} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted disabled:opacity-50" aria-label={tx(k("Share your location"))}>
          <MapPinned className="h-4 w-4" />
        </button>
        <textarea
          value={props.body}
          onChange={(event) => props.onBodyChange(event.target.value)}
          rows={1}
          maxLength={4000}
          placeholder={tx(k("Write a message…"))}
          aria-label={tx(k("Message"))}
          aria-describedby="message-composer-hint"
          enterKeyHint="send"
          autoComplete="off"
          className="max-h-32 min-h-11 flex-1 resize-none rounded-2xl border border-border bg-background px-3 py-2.5 text-sm outline-none focus:border-primary"
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (canSend) props.onSend();
            }
          }}
        />
        <button type="submit" disabled={!canSend} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl bg-primary text-primary-foreground disabled:opacity-50" aria-label={tx(k("Send message"))}>
          {props.working ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
      <p id="message-composer-hint" className="sr-only">{tx(k("Press Enter to send. Press Shift plus Enter for a new line."))}</p>
    </form>
  );
}