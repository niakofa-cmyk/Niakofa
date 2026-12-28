import { ArrowLeft, MoreHorizontal, Phone, Search, Video } from "lucide-react";
import { MessageAvatar } from "./MessageAvatar";
import { k, useBasics } from "@/lib/basics";

export function ConversationHeader({
  title,
  subtitle,
  avatarUrl,
  active,
  onBack,
  onInfo,
  onSearch,
  onVoiceCall,
  onVideoCall,
}: {
  title: string;
  subtitle?: string | null;
  avatarUrl?: string | null;
  active?: boolean | null;
  onBack?: () => void;
  onInfo?: () => void;
  onSearch?: () => void;
  onVoiceCall?: () => void;
  onVideoCall?: () => void;
}) {
  const tx = useBasics();
  return (
    <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
      {onBack && <button type="button" onClick={onBack} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl hover:bg-muted lg:hidden" aria-label={tx(k("Back to conversations"))}><ArrowLeft className="h-5 w-5" /></button>}
      <MessageAvatar name={title} avatarUrl={avatarUrl} size={40} active={active} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-black">{title}</p>
        <p className="text-[10px] text-muted-foreground">{active ? tx(k("Active now")) : subtitle || tx(k("Conversation"))}</p>
      </div>
      <button type="button" onClick={onVoiceCall} disabled={!onVoiceCall} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40" title={tx(k("Voice call"))} aria-label={tx(k("Voice call"))}><Phone className="h-4 w-4" /></button>
      <button type="button" onClick={onVideoCall} disabled={!onVideoCall} className="hidden min-h-11 min-w-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 sm:inline-flex" title={tx(k("Video call"))} aria-label={tx(k("Video call"))}><Video className="h-4 w-4" /></button>
      {onSearch && <button type="button" onClick={onSearch} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl hover:bg-muted" aria-label={tx(k("Search this conversation"))} title={tx(k("Search this conversation"))}><Search className="h-4 w-4" /></button>}
      {onInfo && <button type="button" onClick={onInfo} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl hover:bg-muted" aria-label={tx(k("Conversation info"))}><MoreHorizontal className="h-4 w-4" /></button>}
    </header>
  );
}