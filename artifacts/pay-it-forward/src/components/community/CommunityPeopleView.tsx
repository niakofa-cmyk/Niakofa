import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { LockKeyhole, MapPin, MessageCircle, Search, X } from "lucide-react";
import { authHeaders } from "@/lib/auth";
import { useAppContext } from "@/lib/AppContext";
import { resolvePeopleCity } from "@/lib/people-city";
import { MessageAvatar } from "@/components/messages/MessageAvatar";
import { k, useBasics } from "@/lib/basics";
import "@/components/community/CommunityHomeView.css";
import "./river-community-slice.css";
import { RiverPatternBand } from "./RiverPatternBand";

type Person = {
  id: number;
  name: string;
  avatar_url: string | null;
  city?: string | null;
};

/**
 * People is scoped to the account's own server-derived city, matching
 * the shell/profile place label. It deliberately does not use the
 * member's Diaspora Hub: Hubs are deferred, and a hub city (e.g.
 * New York) is not the member's local community. When the account has
 * no city yet the list is unscoped — there is no hardcoded pilot-city
 * fallback steering the viewer to the wrong city.
 */
export function CommunityPeopleView() {
  const { currentUser } = useAppContext();
  const tx = useBasics();
  const peopleCity = resolvePeopleCity(currentUser?.city);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const value = query.trim();
    requestRef.current?.abort();
    setError(null);
    if (value.length === 1) {
      setPeople([]);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    const params = new URLSearchParams();
    if (peopleCity) params.set("city", peopleCity);
    if (value.length >= 2) params.set("q", value);
    const timer = window.setTimeout(() => {
      void fetch(`/api/messages/direct/users?${params.toString()}`, {
        headers: authHeaders(),
        signal: controller.signal,
      })
        .then(async (response) => {
          const data = await response.json().catch(() => ({})) as { users?: Person[] };
          if (!response.ok) throw new Error("Could not load approved neighbors.");
          return Array.isArray(data.users) ? data.users : [];
        })
        .then((users) => {
          if (!controller.signal.aborted) setPeople(users);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setPeople([]);
            setError("Could not load approved neighbors.");
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, retryKey, peopleCity]);

  const searching = query.trim().length >= 2;

  return (
    <section aria-label={tx(k("Community people"))} className="nia-people">
      <header className="nia-people__hero">
        <p className="nia-people__eyebrow">{tx(k("Niakofa · Community"))}</p>
        <h1 className="nia-people__title">{peopleCity ? tx(k("People in {{city}}"), { city: peopleCity }) : tx(k("People near you"))}</h1>
        <p className="nia-people__lede">
          {peopleCity
            ? tx(k("Find approved neighbors in {{city}} and begin a private conversation. No connection status—just a way to say hello."), { city: peopleCity })
            : tx(k("Find approved neighbors near you and begin a private conversation. No connection status—just a way to say hello."))}
        </p>
        <label className="nia-people__search">
          <Search className="nia-people__search-icon h-4 w-4" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tx(k("Search people by name"))}
            aria-label={tx(k("Search approved neighbors by name"))}
            className="nia-people__input"
            data-testid="input-community-people-search"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={tx(k("Clear people search"))}
              className="nia-people__clear"
              data-testid="button-clear-people-search"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </label>
        <p className="nia-people__privacy"><LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" /> {tx(k("Only approved neighbors appear here. Email addresses stay private."))}</p>
        <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--people-header" />
      </header>

      <div className="mt-3" aria-live="polite">
          {loading && (
            <div className="nia-people__results" role="status" aria-label={tx(k("Loading approved neighbors"))}>
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="nia-people__person" aria-hidden="true">
                  <div className="h-10 w-10 animate-pulse rounded-full bg-[#edf1f4]" />
                  <div className="h-3 w-32 animate-pulse rounded bg-[#edf1f4]" />
                </div>
              ))}
            </div>
          )}
          {!loading && error && (
            <div className="nia-people__result-box" role="alert">
              <p>{tx(k("Could not load approved neighbors."))}</p>
              <button
                type="button"
                onClick={() => setRetryKey((value) => value + 1)}
                className="mt-3 inline-flex min-h-11 items-center justify-center rounded-xl border border-[#e8b99f] bg-white px-4 font-bold text-[#a94f25] transition hover:bg-[#fff3eb]"
                data-testid="button-retry-people-search"
              >
                {tx(k("Try again"))}
              </button>
            </div>
          )}
          {!loading && !error && people.length === 0 && (
            <div className="nia-people__result-box nia-people__river-empty">
              <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--people-empty" />
              {searching
                ? (peopleCity
                  ? tx(k("No approved neighbors in {{city}} found for that search. Try another name."), { city: peopleCity })
                  : tx(k("No approved neighbors found for that search. Try another name.")))
                : (peopleCity
                  ? tx(k("No approved neighbors in {{city}} yet. As neighbors join and are approved, they will appear here."), { city: peopleCity })
                  : tx(k("No approved neighbors yet. As neighbors join and are approved, they will appear here.")))}
            </div>
          )}
          {!loading && people.length > 0 && (
            <div className="nia-people__results">
              {people.map((person) => (
                <article key={person.id} className="nia-people__person" data-testid={`card-approved-neighbor-${person.id}`}>
                  <MessageAvatar name={person.name} avatarUrl={person.avatar_url} size={40} />
                  <div className="min-w-0">
                    <p className="nia-people__person-name" data-testid={`text-neighbor-name-${person.id}`}>{person.name}</p>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground">
                      <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                       {person.city?.trim() || tx(k("City not listed"))}
                    </p>
                  </div>
                  <Link
                    href={`/messages?mode=direct&recipientId=${encodeURIComponent(String(person.id))}`}
                    className="nia-people__message"
                    aria-label={tx(k("Message {{name}}"), { name: person.name })}
                    data-testid={`link-message-neighbor-${person.id}`}
                  >
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    {tx(k("Message"))}
                  </Link>
                </article>
              ))}
            </div>
          )}
          {query.trim().length === 1 && (
            <p className="nia-people__status">{tx(k("Search with at least two characters to find an approved neighbor."))}</p>
          )}
      </div>
    </section>
  );
}
