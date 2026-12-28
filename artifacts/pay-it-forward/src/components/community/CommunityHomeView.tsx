import { Globe2 } from "lucide-react";
import { Link } from "wouter";
import HubCommunityFeedPanel from "@/components/community/HubCommunityFeedPanel";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { CommunityMomentsExperience } from "@/components/community/CommunityMomentsExperience";
import { CommunityHomeLaunchPanel } from "@/components/community/CommunityHomeLaunchPanel";
import { k, useBasics } from "@/lib/basics";
import "@/components/community/CommunityHomeView.css";
import "@/components/community/river-community-slice.css";

type CommunityHomeViewProps = {
  hubId: number | null;
  hubResolved: boolean;
  sparkComposerSignal: number;
  openSparkId: number | null;
  openPostId: number | null;
  onOpenSparkComposer: () => void;
  searchQuery: string;
};

export function CommunityHomeView({
  hubId,
  hubResolved,
  sparkComposerSignal,
  openSparkId,
  openPostId,
  onOpenSparkComposer,
  searchQuery,
}: CommunityHomeViewProps) {
  const tx = useBasics();

  if (!hubResolved) {
    return (
      <section className="nia-home nk-river-home" aria-label={tx(k("Community home"))}>
        <CommunityHomeLaunchPanel />
        <div className="nia-home__loading" role="status" aria-label={tx(k("Loading Community home"))}>
          <div className="nia-home__skeleton" />
          <div className="nia-home__skeleton" />
          <div className="nia-home__skeleton" />
        </div>
        <span className="sr-only">{tx(k("Loading your Community"))}</span>
      </section>
    );
  }

  if (hubId === null) {
    return (
      <section className="nia-home nk-river-home" aria-label={tx(k("Community home"))}>
        <CommunityHomeLaunchPanel />
        <CommunityMomentsExperience
          hubId={null}
          openComposerSignal={sparkComposerSignal}
          openSparkId={openSparkId}
          compact
        />
        <div className="nia-home__empty">
          <Globe2 className="mx-auto mb-3 h-8 w-8 text-[#2866a6]" aria-hidden="true" />
          {isLaunchFeatureEnabled("diaspora") ? (
            <>
              <h2 className="text-lg font-extrabold">Choose a Hub to find your people</h2>
              <p>Join a Hub in Diaspora to see neighborhood posts and shared updates here.</p>
              <Link
                href="/diaspora"
                className="mt-4 inline-flex min-h-11 items-center justify-center rounded-full bg-[#2866a6] px-5 py-2 text-sm font-bold text-white transition hover:bg-[#1f568e]"
              >
                Explore Diaspora
              </Link>
            </>
          ) : (
            <>
              <h2 className="text-lg font-extrabold">{tx(k("Help and be helped nearby"))}</h2>
              <p>{tx(k("Ask for help, offer what you can, and connect with neighbors in the Exchange."))}</p>
              <Link
                href="/community?tab=exchange"
                className="mt-4 inline-flex min-h-11 items-center justify-center rounded-full bg-[#2866a6] px-5 py-2 text-sm font-bold text-white transition hover:bg-[#1f568e]"
              >
                {tx(k("Open Exchange"))}
              </Link>
              <Link
                href="/request/new?category=emergency&urgency=emergency"
                className="ml-2 mt-4 inline-flex min-h-11 items-center justify-center rounded-full bg-[#ff5a5f] px-5 py-2 text-sm font-bold text-[#08182b]"
              >
                {tx(k("Emergency help"))}
              </Link>
            </>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="nia-home nk-river-home" aria-label={tx(k("Community home"))}>
      <CommunityHomeLaunchPanel />
      <HubCommunityFeedPanel
        hubId={hubId}
        socialHomeMode
        openPostId={openPostId}
        onOpenStoryComposer={onOpenSparkComposer}
        searchQuery={searchQuery}
        homeInterstitial={(
          <CommunityMomentsExperience
            hubId={hubId}
            openSparkId={openSparkId}
            openComposerSignal={sparkComposerSignal}
            compact
          />
        )}
      />
    </section>
  );
}