import {
  ArrowRight,
  HandHeart,
  HeartHandshake,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import {
  getGetPoolStatsQueryKey,
  getGetRequestsQueryKey,
  useGetPoolStats,
  useGetRequests,
  type HelpRequest,
} from "@workspace/api-client-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { k, useBasics } from "@/lib/basics";
import "./community-home-launch.css";

const OPEN_REQUESTS_PARAMS = { status: "open" as const };

function formatCurrency(value: number, locale: string): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(locale.toLowerCase().startsWith("es") ? "es-US" : "en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);
}

function RequestCard({ request }: { request: HelpRequest }) {
  const tx = useBasics();
  const isEmergency = request.urgency === "emergency";
  const isHighPriority = request.urgency === "high";

  return (
    <Link
      href={`/request/${request.id}/view`}
      className="gv-request-card"
      data-testid="home-open-request-card"
      aria-label={tx(k("Open request: {{title}}"), { title: request.title })}
    >
      <span className="gv-request-card__copy">
        {(isEmergency || isHighPriority) && (
          <span className={isEmergency ? "gv-request-card__badge gv-request-card__badge--urgent" : "gv-request-card__badge"}>
            {isEmergency ? tx(k("Emergency request")) : tx(k("High-priority request"))}
          </span>
        )}
        <span className="gv-request-card__title">{request.title}</span>
      </span>
      <ArrowRight className="gv-request-card__arrow" aria-hidden="true" />
    </Link>
  );
}

export function CommunityHomeLaunchPanel() {
  const tx = useBasics();
  const { i18n } = useTranslation();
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

  const requests = Array.isArray(requestData) ? requestData.slice(0, 3) : [];
  const locale = i18n.resolvedLanguage ?? i18n.language;

  return (
    <section className="gv-home-panel" aria-label={tx(k("Community help at a glance"))}>
      <header className="gv-home-panel__intro">
        <p className="gv-home-panel__eyebrow">{tx(k("Neighbors helping neighbors"))}</p>
        <h1 className="gv-home-panel__title">{tx(k("Ask. Offer. Support."))}</h1>
        <p className="gv-home-panel__lede">
          {tx(k("Ask when you need support, or offer what you can."))}
        </p>
      </header>

      <div className="gv-home-actions" aria-label={tx(k("Choose how to help"))}>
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
        <div className="gv-pool-card__main">
          <span className="gv-pool-card__icon"><HeartHandshake aria-hidden="true" /></span>
          <div className="gv-pool-card__copy">
            <h2 id="gv-pool-card-title">{tx(k("Community Pool"))}</h2>
            <p>{tx(k("Public pool balance and transparency."))}</p>
          </div>
        </div>
        <div className="gv-pool-card__stat">
          <span className="gv-pool-card__label">{tx(k("Current balance"))}</span>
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
            <>
              <strong data-testid="home-pool-balance">{formatCurrency(pool.balance, locale)}</strong>
              {!pool.enabled && <span className="gv-pool-card__paused">{tx(k("The Community Pool is paused."))}</span>}
            </>
          ) : null}
        </div>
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
            {requests.map((request) => <RequestCard key={request.id} request={request} />)}
            {requestsError && (
              <p className="gv-request-stale" role="status">
                {tx(k("Refresh failed. Showing the last available requests."))}
              </p>
            )}
          </div>
        ) : (
          <div className="gv-request-state" role="status">
            <p>{tx(k("No open requests are listed right now."))}</p>
            <Link className="gv-text-link" href="/requests" data-testid="home-browse-empty-requests">
              {tx(k("Browse all requests"))}
              <ArrowRight aria-hidden="true" />
            </Link>
          </div>
        )}
      </section>
    </section>
  );
}
