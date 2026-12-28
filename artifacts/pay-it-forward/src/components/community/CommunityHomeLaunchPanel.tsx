import { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  HandHeart,
  HeartHandshake,
  LoaderCircle,
  Map,
  Navigation2,
  RefreshCw,
} from "lucide-react";
import {
  getGetPoolStatsQueryKey,
  getGetRequestsQueryKey,
  useGetPoolStats,
  useGetRequests,
  type HelpRequest,
} from "@workspace/api-client-react";
import { HELP_CATEGORY_LABELS, type HelpCategory } from "@workspace/trust-tiers";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useAppContext } from "@/lib/AppContext";
import { k, useBasics } from "@/lib/basics";
import {
  filterHomeRequests,
  type HomeRequestCategoryFilter,
} from "@/lib/community-home-requests";
import { RiverPatternBand } from "@/components/community/RiverPatternBand";
import "./community-home-launch.css";
import "./river-community-slice.css";

const OPEN_REQUESTS_PARAMS = { status: "open" as const };

const HOME_CATEGORY_FILTERS: readonly HomeRequestCategoryFilter[] = [
  "all",
  "groceries",
  "transportation",
  "errands",
  "home_repair",
  "emergency",
];

function formatCurrency(value: number, locale: string): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(locale.toLowerCase().startsWith("es") ? "es-US" : "en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatTimeAgo(value: string, locale: string): string | null {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;

  const elapsedSeconds = (timestamp - Date.now()) / 1_000;
  const units = [
    { unit: "year" as const, seconds: 31_536_000 },
    { unit: "month" as const, seconds: 2_592_000 },
    { unit: "week" as const, seconds: 604_800 },
    { unit: "day" as const, seconds: 86_400 },
    { unit: "hour" as const, seconds: 3_600 },
    { unit: "minute" as const, seconds: 60 },
  ];
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const unit = units.find((candidate) => Math.abs(elapsedSeconds) >= candidate.seconds);
  if (!unit) return relative.format(0, "second");
  return relative.format(Math.round(elapsedSeconds / unit.seconds), unit.unit);
}

function getCategoryLabel(category: string, i18n: ReturnType<typeof useTranslation>["i18n"]): string {
  const fallback = HELP_CATEGORY_LABELS[category as HelpCategory] ?? category.replaceAll("_", " ");
  return String(i18n.t(`category.${category}`, { defaultValue: fallback }));
}

function RequestCard({
  request,
  categoryLabel,
  locale,
}: {
  request: HelpRequest;
  categoryLabel: string;
  locale: string;
}) {
  const tx = useBasics();
  const isEmergency = request.urgency === "emergency";
  const isHighPriority = request.urgency === "high";
  const timeAgo = formatTimeAgo(request.created_at, locale);

  return (
    <Link
      href={`/request/${request.id}/view`}
      className="gv-request-card"
      data-testid="home-open-request-card"
      aria-label={tx(k("Open request: {{title}}"), { title: request.title })}
    >
      <span className="gv-request-card__copy">
        <span className="gv-request-card__badges">
          <span className="gv-request-card__category">{categoryLabel}</span>
          {(isEmergency || isHighPriority) && (
            <span className={isEmergency ? "gv-request-card__badge gv-request-card__badge--urgent" : "gv-request-card__badge"}>
              {isEmergency ? tx(k("Emergency request")) : tx(k("High-priority request"))}
            </span>
          )}
        </span>
        <span className="gv-request-card__title">{request.title}</span>
        <span className="gv-request-card__meta">
          <span>{tx(k("Open"))}</span>
          {timeAgo && <time dateTime={request.created_at}>{timeAgo}</time>}
        </span>
      </span>
      <ArrowRight className="gv-request-card__arrow" aria-hidden="true" />
    </Link>
  );
}

export function CommunityHomeLaunchPanel() {
  const tx = useBasics();
  const { i18n } = useTranslation();
  const { currentUser, helperModeActive, activeRequestId } = useAppContext();
  const [categoryFilter, setCategoryFilter] = useState<HomeRequestCategoryFilter>("all");
  const {
    data: requestData,
    isLoading: requestsLoading,
    isError: requestsError,
    refetch: refetchRequests,
  } = useGetRequests(OPEN_REQUESTS_PARAMS, {
    query: {
      queryKey: getGetRequestsQueryKey(OPEN_REQUESTS_PARAMS),
      staleTime: 20_000,
      refetchInterval: 60_000,
    },
  });
  const {
    data: pool,
    isLoading: poolLoading,
    isError: poolError,
    refetch: refetchPool,
  } = useGetPoolStats({
    query: {
      queryKey: getGetPoolStatsQueryKey(),
      staleTime: 30_000,
      refetchInterval: 60_000,
    },
  });

  const allOpenRequests = Array.isArray(requestData) ? requestData : [];
  const requests = filterHomeRequests(allOpenRequests, categoryFilter);
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const city = currentUser?.city?.trim();
  const reserveCoverage = typeof pool?.pool_health_pct === "number"
    ? Math.max(0, Math.min(100, pool.pool_health_pct))
    : null;

  return (
    <section className="gv-home-panel nk-river-home" aria-label={tx(k("Community help at a glance"))}>
      <header className="gv-home-panel__intro">
        <span className="gv-home-orb" aria-hidden="true">
          <img src="/brand/niakofa-logo-master-128.webp" alt="" aria-hidden="true" className="nk-river-home-mark" />
        </span>
        <div className="gv-home-panel__hero-copy">
          <p className="gv-home-panel__eyebrow">
            {tx(k("The Global Village"))}{city ? ` · ${city}` : ""}
          </p>
          <h1 className="gv-home-panel__title">
            <span lang="zu">{tx(k("Sawubona"))}</span>
            {" — "}
            <span className="gv-home-panel__accent">{tx(k("I see you"))}</span>
          </h1>
          <p className="gv-home-panel__lede">
            {tx(k("I see you — we see each other"))} · <span lang="zu">isiZulu</span>
          </p>
          <p className="gv-home-panel__mission">{tx(k("Help Today. Pay It Forward Tomorrow."))}</p>
          <p className="gv-home-panel__meta" role="status" aria-live="polite">
            <span className="gv-home-panel__live-dot" aria-hidden="true" />
            {requestsLoading && !requestData
              ? tx(k("Loading open requests"))
              : Array.isArray(requestData)
                ? tx(k("{{count}} open requests listed"), { count: allOpenRequests.length })
                : requestsError
                  ? tx(k("Open request count unavailable"))
                  : null}
          </p>
        </div>
        <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--home-header" />
      </header>

      <div className="gv-home-actions" role="group" aria-label={tx(k("Choose how to help"))}>
        <Link className="gv-home-action gv-home-action--ask" href="/request/new" data-testid="home-ask-action">
          <span className="gv-home-action__icon"><HandHeart aria-hidden="true" /></span>
          <span className="gv-home-action__copy">
            <span className="gv-home-action__title">{tx(k("Ask for help"))}</span>
            <span className="gv-home-action__description">{tx(k("Tell the community what would help you."))}</span>
          </span>
          <ArrowRight className="gv-home-action__arrow" aria-hidden="true" />
        </Link>
        <Link className="gv-home-action gv-home-action--offer" href="/requests" data-testid="home-offer-action">
          <span className="gv-home-action__icon"><HeartHandshake aria-hidden="true" /></span>
          <span className="gv-home-action__copy">
            <span className="gv-home-action__title">{tx(k("Offer help"))}</span>
            <span className="gv-home-action__description">{tx(k("Browse open requests and choose what you can offer."))}</span>
          </span>
          <ArrowRight className="gv-home-action__arrow" aria-hidden="true" />
        </Link>
      </div>

      <section className="gv-pool-card" aria-labelledby="gv-pool-card-title" data-testid="home-pool-card">
        <div className="gv-pool-card__heading">
          <span className="gv-home-panel__eyebrow">{tx(k("Community Pool"))}</span>
          {pool && (
            <span className={`gv-pool-card__status${pool.enabled ? "" : " is-paused"}`}>
              {tx(k(pool.enabled ? "Active" : "Paused"))}
            </span>
          )}
        </div>
        <h2 id="gv-pool-card-title" className="gv-pool-card__title">
          {tx(k("Help Today. Pay It Forward Tomorrow."))}
        </h2>
        <p className="gv-pool-card__copy">
          {tx(k("See the live Community Pool balance and current reserve coverage."))}
        </p>

        {poolLoading && !pool ? (
          <span className="gv-pool-card__loading" role="status">
            <LoaderCircle className="animate-spin" aria-hidden="true" />
            {tx(k("Loading Community Pool"))}
          </span>
        ) : poolError && !pool ? (
          <span className="gv-pool-card__error" role="alert">
            {tx(k("Community Pool figures are temporarily unavailable."))}
          </span>
        ) : pool ? (
          <div className="gv-pool-card__data">
            <div className="gv-pool-card__balance">
              <span className="gv-pool-card__label">{tx(k("Current balance"))}</span>
              <strong data-testid="home-pool-balance">{formatCurrency(pool.balance, locale)}</strong>
            </div>
            {reserveCoverage !== null && (
              <div className="gv-pool-card__coverage">
                <div className="gv-pool-card__coverage-label">
                  <span>{tx(k("Reserve coverage"))}</span>
                  <strong>{reserveCoverage}%</strong>
                </div>
                <div
                  className="gv-pool-card__progress"
                  role="progressbar"
                  aria-label={tx(k("Reserve coverage"))}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={reserveCoverage}
                >
                  <span style={{ width: `${reserveCoverage}%` }} />
                </div>
              </div>
            )}
            {!pool.enabled && <p className="gv-pool-card__paused">{tx(k("The Community Pool is paused."))}</p>}
          </div>
        ) : null}

        <div className="gv-pool-card__actions">
          {poolError && (
            <button
              type="button"
              className="gv-icon-action"
              data-testid="home-retry-pool"
              aria-label={tx(k("Retry loading Community Pool"))}
              onClick={() => { void refetchPool(); }}
              disabled={poolLoading}
            >
              <RefreshCw aria-hidden="true" />
            </button>
          )}
          <Link href="/community/pool" className="gv-pool-card__link" data-testid="home-pool-details">
            {tx(k("View Pool details"))}
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      </section>

      <Link
        className="gv-home-action gv-home-action--emergency"
        href="/request/new?category=emergency&urgency=emergency"
        data-testid="home-emergency-action"
      >
        <span className="gv-home-action__icon"><AlertTriangle aria-hidden="true" /></span>
        <span className="gv-home-action__copy">
          <span className="gv-home-action__title">{tx(k("Emergency help"))}</span>
          <span className="gv-home-action__description">{tx(k("Urgent need nearby — Niakofa is not an emergency service; call 911 first."))}</span>
        </span>
        <ArrowRight className="gv-home-action__arrow" aria-hidden="true" />
      </Link>

      {helperModeActive && activeRequestId != null && (
        <Link
          href={`/request/${activeRequestId}`}
          className="gv-home-active-job"
          data-testid="home-active-job"
          aria-label={tx(k("Return to active job"))}
        >
          <Navigation2 aria-hidden="true" />
          <span>{tx(k("Return to active job"))}</span>
          <ArrowRight aria-hidden="true" />
        </Link>
      )}

      <Link href="/" className="gv-map-strip" data-testid="home-open-map">
        <span className="gv-map-strip__icon" aria-hidden="true"><Map /></span>
        <span className="gv-map-strip__copy">
          <span className="gv-home-panel__eyebrow">{tx(k("Live neighborhood map"))}</span>
          <strong>{tx(k("Browse requests on the map"))}</strong>
          <span>{tx(k("Request locations are approximate; exact destinations are limited to the requester, matched helper, and authorized admins."))}</span>
        </span>
        <ArrowRight className="gv-map-strip__arrow" aria-hidden="true" />
      </Link>

      <section className="gv-open-requests" aria-labelledby="gv-open-requests-title">
        <div className="gv-open-requests__heading">
          <div>
            <p className="gv-home-panel__eyebrow">{tx(k("Ways to show up"))}</p>
            <h2 id="gv-open-requests-title">{tx(k("Open requests"))}</h2>
          </div>
          <Link className="gv-text-link" href="/requests" data-testid="home-all-requests">
            {tx(k("View all requests"))}
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>

        <div className="gv-home-chips" role="group" aria-label={tx(k("Filter requests by category"))}>
          {HOME_CATEGORY_FILTERS.map((category) => {
            const label = category === "all"
              ? tx(k("All"))
              : getCategoryLabel(category, i18n);
            return (
              <button
                key={category}
                type="button"
                className="gv-home-chip"
                data-testid={`home-category-${category}`}
                aria-pressed={categoryFilter === category}
                onClick={() => setCategoryFilter(category)}
              >
                {label}
              </button>
            );
          })}
        </div>

        {requestsLoading && !requestData ? (
          <div className="gv-request-list" role="status" aria-label={tx(k("Loading open requests"))}>
            <div className="gv-request-skeleton" aria-hidden="true" />
            <div className="gv-request-skeleton" aria-hidden="true" />
            <div className="gv-request-skeleton" aria-hidden="true" />
          </div>
        ) : requestsError && !requestData ? (
          <div className="gv-request-state gv-request-state--error" role="alert">
            <p>{tx(k("Open requests could not be loaded."))}</p>
            <button type="button" data-testid="home-retry-requests" className="gv-retry-link" onClick={() => { void refetchRequests(); }}>
              {tx(k("Retry loading requests"))}
            </button>
          </div>
        ) : requests.length > 0 ? (
          <div className="gv-request-list">
            {requests.map((request) => (
              <RequestCard
                key={request.id}
                request={request}
                categoryLabel={getCategoryLabel(request.category, i18n)}
                locale={locale}
              />
            ))}
            {requestsError && (
              <p className="gv-request-stale" role="status">
                {tx(k("Refresh failed. Showing the last available requests."))}
              </p>
            )}
          </div>
        ) : (
          <div className="gv-request-state nk-river-home-empty" role="status">
            <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--empty" />
            <div className="nk-river-home-empty__content">
              <p>
                {categoryFilter === "all"
                  ? tx(k("No open requests are listed right now."))
                  : tx(k("No open requests match this category."))}
              </p>
              {categoryFilter !== "all" ? (
                <button
                  type="button"
                  className="gv-retry-link"
                  onClick={() => setCategoryFilter("all")}
                  data-testid="home-clear-category"
                >
                  {tx(k("Show all categories"))}
                </button>
              ) : (
                <Link className="gv-text-link" href="/requests" data-testid="home-browse-empty-requests">
                  {tx(k("Browse all requests"))}
                  <ArrowRight aria-hidden="true" />
                </Link>
              )}
            </div>
            <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--empty" />
          </div>
        )}
      </section>
      <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--home-footer" />
    </section>
  );
}
