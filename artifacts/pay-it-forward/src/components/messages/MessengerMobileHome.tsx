import { ArrowLeft, Bell, MessageCircle, Menu, PenSquare, Search, UsersRound } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { authHeaders } from "@/lib/auth";
import { wsSubscribe } from "@/lib/wsClient";
import { MessengerAskNia } from "./MessengerAskNia";
import { formatMessageTimestamp } from "@/lib/messageTimestamp";
import type { UnifiedConversation } from "@/lib/unifiedConversation";
import { MessageAvatar } from "./MessageAvatar";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { useCommunityNotifications } from "@/components/community/useCommunityNotifications";
import { notificationBadgeCount } from "@/lib/notification-badge";
import { k, useBasics, type Translate } from "@/lib/basics";

type Person = { id: number; name: string; avatar_url: string | null };

function preview(item: UnifiedConversation, tx: Translate): string {
  if (item.lastMessage?.trim()) return item.lastMessage;
  if (item.kind === "request") return tx(k("Request conversation"));
  if (item.kind === "hub") return "Hub conversation";
  return tx(k("Start a conversation"));
}

export function MessengerMobileHome({
  items,
  people,
  searchResults,
  search,
  onSearchChange,
  onSelect,
  onSelectPerson,
  onCompose,
  onNotifications,
  onMenu,
  onBackToApp,
  onCommunity,
}: {
  items: UnifiedConversation[];
  people: Person[];
  searchResults: Person[];
  search: string;
  onSearchChange: (value: string) => void;
  onSelect: (item: UnifiedConversation) => void;
  onSelectPerson: (person: Person) => void;
  onCompose: () => void;
  onNotifications: () => void;
  onMenu: () => void;
  onBackToApp: () => void;
  onCommunity: () => void;
}) {
  const tx = useBasics();
  const [view, setView] = useState<"chats" | "people">("chats");
  const { unreadCount: serverUnreadCount } = useCommunityNotifications();
  const notificationsBadge = notificationBadgeCount(serverUnreadCount, 0);
  const chatsBadge = notificationBadgeCount(items.reduce((total, item) => total + item.unreadCount, 0), 0);
  const [activePeople, setActivePeople] = useState<Array<Person & { active_now?: boolean }>>(people);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const peopleResponse = await fetch("/api/messages/people", { headers: authHeaders() });
      if (cancelled) return;
      if (peopleResponse.ok) {
        const data = await peopleResponse.json() as { people?: Array<Person & { active_now?: boolean }> };
        if (Array.isArray(data.people)) setActivePeople(data.people);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => wsSubscribe((event) => {
    if (event.type !== "presence_update") return;
    const payload = event.payload as { user_id?: number; status?: string };
    if (!payload.user_id) return;
    setActivePeople((current) => current.map((person) => (
      person.id === payload.user_id
        ? { ...person, active_now: payload.status === "ONLINE" }
        : person
    )));
  }), []);

  const visiblePeople = useMemo(() => {
    if (search.trim()) return searchResults;
    return activePeople;
  }, [activePeople, search, searchResults]);
  return (
    <main className="min-h-[100dvh] bg-background text-foreground pb-[5.5rem]">
      <header className="px-4 pb-2 pt-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={onBackToApp} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-muted" aria-label={tx(k("Back to Niakofa app"))} title={tx(k("Back to Niakofa app"))}>
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h1 className="truncate text-[2rem] font-black tracking-[-0.04em]">{tx(k("Messages"))}</h1>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" onClick={onCompose} className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted" aria-label={tx(k("New message"))} title={tx(k("New message"))}>
              <PenSquare className="h-6 w-6" />
            </button>
            <button type="button" onClick={onCommunity} className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted" aria-label={tx(k("Open Niakofa Community"))} title={tx(k("Open Niakofa Community"))}>
              <UsersRound className="h-6 w-6" />
            </button>
          </div>
        </div>
        <label className="relative mt-3 block">
          <Search className="pointer-events-none absolute left-4 top-3.5 h-5 w-5 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={isLaunchFeatureEnabled("nia") ? tx(k("Ask Nia or search")) : tx(k("Search messages"))}
            aria-label={isLaunchFeatureEnabled("nia") ? tx(k("Ask Nia or search messages")) : tx(k("Search messages"))}
            className="min-h-12 w-full rounded-full border-0 bg-muted px-12 text-base outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-primary/30"
          />
        </label>
      </header>

      {isLaunchFeatureEnabled("nia") && search.trim().length >= 2 && (
        <MessengerAskNia query={search} onClose={() => onSearchChange("")} />
      )}

      <section aria-label={view === "chats" ? tx(k("Messages")) : tx(k("People"))} className="px-2">
        {view === "people" ? (
          visiblePeople.length ? visiblePeople.map((person) => (
            <button key={person.id} type="button" onClick={() => onSelectPerson(person)} className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left active:bg-muted">
              <MessageAvatar name={person.name} avatarUrl={person.avatar_url} size={56} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 truncate text-[16px] font-bold">
                  <span className="truncate">{person.name}</span>
                  {activePeople.some((candidate) => candidate.id === person.id && candidate.active_now) && <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-label={tx(k("Active now"))} />}
                </span>
                <span className="block truncate text-sm text-muted-foreground">{tx(k("Start a direct conversation"))}</span>
              </span>
            </button>
          )) : (
            <div className="px-6 py-16 text-center">
              <UsersRound className="mx-auto h-10 w-10 text-muted-foreground" />
              <p className="mt-3 text-base font-black">{tx(k("No people found"))}</p>
              <p className="mt-1 text-sm text-muted-foreground">{tx(k("Search for an approved Niakofa member above. Active people appear first."))}</p>
            </div>
          )
        ) : items.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <MessageCircle className="mx-auto h-10 w-10 text-muted-foreground" />
            <p className="mt-3 text-base font-black">{tx(k("No messages yet"))}</p>
            <p className="mt-1 text-sm text-muted-foreground">{tx(k("Start a conversation with an approved Niakofa member."))}</p>
            <button type="button" onClick={onCompose} className="mt-5 rounded-full bg-primary px-5 py-3 text-sm font-black text-primary-foreground">{tx(k("New message"))}</button>
          </div>
        ) : (
          items.map((item) => (
            <button key={item.key} type="button" onClick={() => onSelect(item)} className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left active:bg-muted">
              <MessageAvatar name={item.title} avatarUrl={item.avatarUrl} size={56} />
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-[16px] ${item.unreadCount > 0 ? "font-black" : "font-bold"}`}>{item.title}</span>
                <span className={`mt-0.5 block truncate text-sm ${item.unreadCount > 0 ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{preview(item, tx)}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-2 self-stretch pt-1">
                <span className="text-xs text-muted-foreground">{formatMessageTimestamp(item.timestamp)}</span>
                {item.unreadCount > 0 && <span className="h-2.5 w-2.5 rounded-full bg-primary" aria-label={tx(k("{{count}} unread"), { count: item.unreadCount })} />}
              </span>
            </button>
          ))
        )}
      </section>

      <nav aria-label={tx(k("Messages navigation"))} className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 px-2 pb-[env(safe-area-inset-bottom)] pt-1 backdrop-blur-xl">
        <div className="flex items-center justify-around">
          <button type="button" onClick={() => setView("chats")} className={`flex min-h-16 min-w-16 flex-col items-center justify-center gap-1 ${view === "chats" ? "text-primary" : "text-muted-foreground"}`} aria-current={view === "chats" ? "page" : undefined} aria-label={chatsBadge > 0 ? tx(k("Chats, {{count}} unread"), { count: chatsBadge }) : tx(k("Chats"))}>
            <span className="relative">
              <MessageCircle className="h-6 w-6" />
              {chatsBadge > 0 && <span className="absolute -right-3 -top-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-black text-primary-foreground">{chatsBadge}</span>}
            </span>
            <span className="text-[11px] font-bold">{tx(k("Chats"))}</span>
          </button>
          <button type="button" onClick={() => setView("people")} className={`flex min-h-16 min-w-16 flex-col items-center justify-center gap-1 ${view === "people" ? "text-primary" : "text-muted-foreground"}`}>
            <UsersRound className="h-6 w-6" />
            <span className="text-[11px] font-bold">{tx(k("People"))}</span>
          </button>
          <button type="button" onClick={onNotifications} className="flex min-h-16 min-w-16 flex-col items-center justify-center gap-1 text-muted-foreground" aria-label={notificationsBadge > 0 ? tx(k("Notifications, {{count}} unread"), { count: notificationsBadge }) : tx(k("Notifications"))}>
            <span className="relative">
              <Bell className="h-6 w-6" />
              {notificationsBadge > 0 && <span className="absolute -right-3 -top-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-black text-primary-foreground">{notificationsBadge}</span>}
            </span>
            <span className="text-[11px] font-bold">{tx(k("Notifications"))}</span>
          </button>
          <button type="button" onClick={onMenu} className="flex min-h-16 min-w-16 flex-col items-center justify-center gap-1 text-muted-foreground">
            <Menu className="h-6 w-6" />
            <span className="text-[11px] font-bold">{tx(k("Menu"))}</span>
          </button>
        </div>
      </nav>
    </main>
  );
}
