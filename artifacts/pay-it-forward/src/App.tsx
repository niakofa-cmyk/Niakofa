import { Switch, Route, Redirect, Router as WouterRouter, useLocation, useRoute } from "wouter";
import { QueryClient, QueryClientProvider, keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppProvider, useAppContext } from "@/lib/AppContext";
import { SpiritEnvironmentProvider } from "@/components/SpiritAnimal/SpiritEnvironmentProvider";
import { BottomNav } from "@/components/BottomNav";
import { DesktopSidebar } from "@/components/DesktopSidebar";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { NiaFab, NiaDrawer } from "@/components/NiaDrawer";
import { useState, useEffect, lazy, Suspense } from "react";
import { useServiceWorkerUpdate } from "@/hooks/useServiceWorkerUpdate";
import { useBuildUpdateNotice } from "@/hooks/useBuildUpdateNotice";
import { useAnimationPreference } from "@/hooks/useAnimationPreference";
import { CIRCLE_ROUTE_ALIASES, SPIRAL_ROUTE_ALIASES } from "@/lib/spirals";
import { KidsHomePage, WarForMarsLandingPage } from "@/pages/kids";
import { DeferredFeaturePage } from "@/pages/deferred-feature";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { captureReturnToFromLocation } from "@/lib/return-to";
import { noteLocationChange } from "@/lib/previous-location";
import { PUBLIC_PAGE_SLUGS, publicPageSlugForPathname } from "@/lib/public-paths";
import { DirectMessageAlias } from "@/pages/direct-message-alias";
import { RiverPatternBand } from "@/components/community/RiverPatternBand";
import "@/components/community/river-community-slice.css";

import MapScreen from "@/pages/map";

const NewRequestScreen     = lazy(() => import("@/pages/request-new"));
const ParkPreviewPage      = lazy(() => import("@/pages/park-preview"));
const ActiveRequestScreen  = lazy(() => import("@/pages/request-active"));
const ProfileScreen        = lazy(() => import("@/pages/profile"));
const SettingsPage         = lazy(() => import("@/pages/settings"));
const WalletScreen         = lazy(() => import("@/pages/wallet"));
const CommunityScreen      = lazy(() => import("@/pages/community"));
const CommunityCreatorMomentsPage = lazy(() => import("@/pages/community-creator-moments"));
const CommunityNotificationsPage = lazy(() => import("@/components/community/CommunityNotificationsPage"));
const AdminScreen          = lazy(() => import("@/pages/admin"));
const AdminOperationsDashboard = lazy(() => import("@/pages/admin-operations"));
const AdminAnalyticsDashboard = lazy(() => import("@/pages/admin-analytics"));
const NotFound             = lazy(() => import("@/pages/not-found"));
const RequesterTrackingScreen = lazy(() => import("@/pages/request-track"));
const LoginScreen          = lazy(() => import("@/pages/login"));
const HelperProfileScreen  = lazy(() => import("@/pages/helper-profile"));
const RequestDetailScreen  = lazy(() => import("@/pages/request-detail"));
const OnboardingScreen     = lazy(() => import("@/pages/onboarding"));
const StripeConnectedScreen = lazy(() => import("@/pages/stripe-connected"));
const HelperDashboardScreen = lazy(() => import("@/pages/helper-dashboard"));
const HelperOnboardingScreen = lazy(() => import("@/pages/helper-onboarding"));
const PendingApprovalScreen = lazy(() => import("@/pages/pending-approval"));
const RecurringScreen      = lazy(() => import("@/pages/recurring"));
const BusinessApplyScreen  = lazy(() => import("@/pages/business-apply"));
const GovSponsorApplyScreen = lazy(() => import("@/pages/gov-sponsor-apply"));
const CivicPortalPage      = lazy(() => import("@/pages/civic-portal"));
const CivicNeedsPage       = lazy(() => import("@/pages/civic-needs"));
const StatusPage           = lazy(() => import("@/pages/status"));
const CancellationTermsPage = lazy(() => import("@/pages/cancellation-terms"));
const PublicPage = lazy(() => import("@/pages/public-pages"));
const RequestsCenterPage   = lazy(() => import("@/components/RequestsCenter").then(({ default: RequestsCenter }) => ({
  default: () => <RequestsCenter />,
})));
// Keep the existing route declaration stable while its implementation moves
// to the shared Requests Center.
const RequestsBrowsePage = RequestsCenterPage;
const AudioCirclesScreen = lazy(() => import("@/pages/audio-circles"));
const AudioCircleRoomScreen = lazy(() => import("@/pages/audio-circle-room"));
const CountyImpactPage     = lazy(() => import("@/pages/county-impact"));
const HubLeaderDashboard   = lazy(() => import("@/pages/hub-leader"));
const CivicTaskNavPage     = lazy(() => import("@/pages/civic-task-nav"));
const FamilySpacesPage     = lazy(() => import("@/pages/family-spaces"));
const FamilyVaultPage      = lazy(() => import("@/pages/family-vault"));
const FamilyMemoryPage     = lazy(() => import("@/pages/family-memory"));
const DashboardPage        = lazy(() => import("@/pages/dashboard"));
const DiasporaDashboardPage = lazy(() => import("@/pages/diaspora-dashboard"));
const MessagesPage = lazy(() => import("@/pages/messages"));
// Compatibility doorway: legacy Diaspora links render the canonical Messages
// surface instead of loading a second full-page messenger.
const DiasporaHubMessagesPage = MessagesPage;
// Keep the named compatibility alias available to route contracts while the
// legacy doorway renders the canonical MessagesPage directly.
void DiasporaHubMessagesPage;
const FamilyTreePage        = lazy(() => import("@/pages/family-tree"));
const HeritageCollectionsPage = lazy(() => import("@/pages/heritage-collections"));
const ResearchCenterPage    = lazy(() => import("@/pages/research-center"));
const PreserveCulturePage   = lazy(() => import("@/pages/preserve-culture"));
const LegacyTimelinePage    = lazy(() => import("@/pages/legacy-timeline"));
const CommunitySpiralsTab = lazy(() => import("@/components/CommunitySpiralsTab").then((module) => ({ default: module.CommunitySpiralsTab })));

// Deferred direct links (2026-12-27 launch deferral): while a flag is off,
// old/bookmarked links land on a safe "coming later" page instead of the
// full feature. /diaspora/messages stays live — it is the canonical core
// Messages surface, not a Diaspora feature.
const DeferredKidsPage = () => <DeferredFeaturePage title="Niakofa Kids" />;
const DeferredDiasporaPage = () => <DeferredFeaturePage title="Diaspora & Hubs" />;
const DeferredFamilyLegacyPage = () => <DeferredFeaturePage title="Family Legacy" />;

function PageFallback() {
  // Route-chunk loading state. Must stay theme-aware (bg-background follows
  // light/dark) and visibly labelled — the old 8px dot on a forced-dark
  // screen read as a blank/frozen page, especially in light mode.
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-background text-foreground px-6 text-center"
    >
      <div
        aria-hidden="true"
        className="w-10 h-10 rounded-full border-[3px] border-primary/25 border-t-primary animate-spin"
      />
      <div>
        <div className="text-xs font-black tracking-[0.24em] uppercase">Niakofa</div>
        <div className="mt-1.5 text-sm text-muted-foreground">Loading…</div>
      </div>
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30000, gcTime: 10 * 60 * 1000, retry: 1, placeholderData: keepPreviousData } },
});

function NiaGlobal() {
  const { currentUser, myLocation, helperModeActive, activeRequestId, userPlace, niaEnabled } = useAppContext();
  const [niaOpen, setNiaOpen] = useState(false);
  const [niaInitialMessage, setNiaInitialMessage] = useState<string | undefined>(undefined);
  const [isAdminExact] = useRoute("/admin");
  const [isAdminOps] = useRoute("/admin/operations");
  const [isAdminAnalytics] = useRoute("/admin/analytics");
  const isAdminSurface = isAdminExact || isAdminOps || isAdminAnalytics;
  const [isOnboarding] = useRoute("/onboarding");
  const [isMap] = useRoute("/");
  const [isStripeConnected] = useRoute("/wallet/connected");
  useEffect(() => { window.openNia = (seedQuestion?: string) => { if (niaEnabled !== true) return; if (seedQuestion) setNiaInitialMessage(seedQuestion); setNiaOpen(true); }; return () => { delete window.openNia; }; }, [niaEnabled]);
  useEffect(() => { if (!niaEnabled && niaOpen) setNiaOpen(false); }, [niaEnabled, niaOpen]);
  if (isAdminSurface || isOnboarding || isStripeConnected) return null;
  const showFloatingFab = !isMap;
  if (niaEnabled === null) return null;
  return <>{showFloatingFab && niaEnabled === true && <NiaFab onClick={() => setNiaOpen(true)} enabled={true} />}<NiaDrawer open={niaEnabled === true && niaOpen} onClose={() => { setNiaOpen(false); setNiaInitialMessage(undefined); }} initialMessage={niaInitialMessage} userId={currentUser?.id ?? null} userName={currentUser?.name ?? null} userLocation={myLocation ? { lat: myLocation.lat, lon: myLocation.lng } : null} userCity={userPlace?.city ?? null} userCounty={userPlace?.county ?? null} userState={userPlace?.state ?? null} helperModeActive={helperModeActive} activeRequestId={activeRequestId} accountType={currentUser?.account_type ?? null} /></>;
}

function AppShell() {
  const { currentUser } = useAppContext();
  // Preserve a deep link that arrived while signed out or pending approval
  // so login/approval can land the user on it instead of home.
  const approvalStatus = (currentUser as (typeof currentUser & { approval_status?: string }) | null)?.approval_status;
  const gated = !currentUser || approvalStatus === "pending" || approvalStatus === "denied";
  useEffect(() => { if (gated) captureReturnToFromLocation(); }, [gated]);
  useAnimationPreference();
  const [isActiveRequest] = useRoute("/request/:id");
  const [isTrackingRequest] = useRoute("/request/:id/track");
  const [isMessages] = useRoute("/messages");
  const [isDiasporaMessages] = useRoute("/diaspora/messages");
  const [isCommunitySurface] = useRoute("/community/:section");
  const [isCommunityCreatorMoments] = useRoute("/community/creators/:authorId");
  const [isCommunityHome] = useRoute("/community");
  const [isCommunityNotifications] = useRoute("/notifications");
  const [isProfile] = useRoute("/profile");
  const [isAdminExact] = useRoute("/admin");
  const [isAdminOps] = useRoute("/admin/operations");
  const [isAdminAnalytics] = useRoute("/admin/analytics");
  const isAdminSurface = isAdminExact || isAdminOps || isAdminAnalytics;
  const [isLogin] = useRoute("/login");
  const [isOnboarding] = useRoute("/onboarding");
  const [isStripeConnected] = useRoute("/wallet/connected");
  const [isAudioSpirals] = useRoute(SPIRAL_ROUTE_ALIASES.discovery[0]);
  const [isAudioCirclesAlias] = useRoute(CIRCLE_ROUTE_ALIASES.discovery);
  const [isAudioSpiralRoom] = useRoute(SPIRAL_ROUTE_ALIASES.room[0]);
  const [isAudioCircleRoomAlias] = useRoute(CIRCLE_ROUTE_ALIASES.room);
  const [isMapRoute] = useRoute("/");
  if (isAdminExact) return <Suspense fallback={<PageFallback />}><AdminScreen /></Suspense>;
  if (!currentUser) return <Suspense fallback={<PageFallback />}><LoginScreen /></Suspense>;
  const extUser = currentUser as (typeof currentUser & { approval_status?: string }) | null;
  if (extUser?.approval_status === 'pending' || extUser?.approval_status === 'denied') return <Suspense fallback={<PageFallback />}><PendingApprovalScreen /></Suspense>;
  const showShell = !isActiveRequest && !isTrackingRequest && !isAdminSurface && !isLogin && !isOnboarding && !isStripeConnected && !isAudioSpirals && !isAudioCirclesAlias && !isAudioSpiralRoom && !isAudioCircleRoomAlias;
  // Community owns its social chrome. Keeping the global navigation here would
  // create a second competing navigation system on Community routes.
   const hideGlobalAppNav = isMessages || isDiasporaMessages || isCommunitySurface || isCommunityHome || isCommunityCreatorMoments || isCommunityNotifications || isProfile;
  const appContentClassName = showShell && !hideGlobalAppNav
    ? isMapRoute
      ? "lg:pl-60"
      : "lg:pl-60 pb-[calc(4.75rem+env(safe-area-inset-bottom))] lg:pb-0"
    : undefined;
  // Mobile bottom nav is fixed (BottomNav, lg:hidden) — reserve its height
  // (+ safe-area) at the page bottom so content isn't hidden under it.
  // Map route excluded: there the nav is a floating button over the map.
  return <><ErrorBoundary fallback={<div className="min-h-[60dvh] flex flex-col items-center justify-center px-6 py-12 text-center"><div className="w-14 h-14 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center mb-4"><span className="text-xl font-black" aria-hidden="true">!</span></div><h2 className="text-lg font-black mb-2">Page crashed</h2><p className="text-sm text-muted-foreground max-w-xs mb-6 leading-relaxed">This page hit an unexpected error. Use the navigation below to go somewhere else, or reload the app.</p><button onClick={() => window.location.reload()} className="bg-primary text-primary-foreground font-black rounded-xl px-6 py-2.5 text-sm">Reload</button></div>}><div className={appContentClassName}><Suspense fallback={<PageFallback />}><Switch>
        <Route path="/login" component={LoginScreen} /><Route path="/onboarding" component={OnboardingScreen} /><Route path="/helper/:id" component={HelperProfileScreen} /><Route path="/request/:id/view" component={RequestDetailScreen} /><Route path="/wallet/connected" component={StripeConnectedScreen} /><Route path="/" component={MapScreen} /><Route path="/parks" component={ParkPreviewPage} /><Route path="/dashboard" component={DashboardPage} /><Route path="/build"><Redirect to="/community/moments?composer=1&source=camera" /></Route><Route path="/community/creators/:authorId" component={CommunityCreatorMomentsPage} /><Route path="/community" component={CommunityScreen} /><Route path="/community/:section" component={CommunityScreen} /><Route path="/community/spirals" component={CommunitySpiralsTab} /><Route path="/notifications" component={CommunityNotificationsPage} /><Route path="/messages" component={MessagesPage} /><Route path="/messages/direct/:conversationId" component={DirectMessageAlias} /><Route path="/request/new" component={NewRequestScreen} /><Route path="/request/:id/track" component={RequesterTrackingScreen} /><Route path="/request/:id" component={ActiveRequestScreen} /><Route path="/wallet" component={WalletScreen} /><Route path="/profile" component={ProfileScreen} /><Route path="/settings" component={SettingsPage} /><Route path="/admin" component={AdminScreen} /><Route path="/admin/operations" component={AdminOperationsDashboard} /><Route path="/helper-dashboard" component={HelperDashboardScreen} /><Route path="/helper-onboarding" component={HelperOnboardingScreen} /><Route path="/pending-approval" component={PendingApprovalScreen} /><Route path="/recurring" component={RecurringScreen} /><Route path="/admin/analytics" component={AdminAnalyticsDashboard} /><Route path="/business/apply" component={BusinessApplyScreen} /><Route path="/gov-sponsor/apply" component={GovSponsorApplyScreen} /><Route path="/civic-portal" component={CivicPortalPage} /><Route path={SPIRAL_ROUTE_ALIASES.discovery[0]} component={AudioCirclesScreen} /><Route path={CIRCLE_ROUTE_ALIASES.discovery} component={AudioCirclesScreen} /><Route path={SPIRAL_ROUTE_ALIASES.room[0]} component={AudioCircleRoomScreen} /><Route path={CIRCLE_ROUTE_ALIASES.room} component={AudioCircleRoomScreen} /><Route path="/civic-task-nav/:needId" component={CivicTaskNavPage} /><Route path="/civic-needs" component={CivicNeedsPage} /><Route path="/requests" component={RequestsBrowsePage} /><Route path="/hub-leader/:id" component={isLaunchFeatureEnabled("diaspora") ? HubLeaderDashboard : DeferredDiasporaPage} /><Route path="/family/:id/memory/:memoryId" component={isLaunchFeatureEnabled("familyLegacy") ? FamilyMemoryPage : DeferredFamilyLegacyPage} /><Route path="/family/:id" component={isLaunchFeatureEnabled("familyLegacy") ? FamilyVaultPage : DeferredFamilyLegacyPage} /><Route path="/diaspora/family" component={isLaunchFeatureEnabled("familyLegacy") ? FamilySpacesPage : DeferredFamilyLegacyPage} /><Route path="/diaspora/vault/:familyId" component={isLaunchFeatureEnabled("familyLegacy") ? FamilyVaultPage : DeferredFamilyLegacyPage} /><Route path="/diaspora/tree" component={isLaunchFeatureEnabled("familyLegacy") ? FamilyTreePage : DeferredFamilyLegacyPage} /><Route path="/diaspora/tree/:familyId" component={isLaunchFeatureEnabled("familyLegacy") ? FamilyTreePage : DeferredFamilyLegacyPage} /><Route path="/diaspora/dna" component={isLaunchFeatureEnabled("diaspora") ? DiasporaDashboardPage : DeferredDiasporaPage} /><Route path="/diaspora/heritage" component={isLaunchFeatureEnabled("diaspora") ? HeritageCollectionsPage : DeferredDiasporaPage} /><Route path="/diaspora/heritage/globe" component={isLaunchFeatureEnabled("diaspora") ? DiasporaDashboardPage : DeferredDiasporaPage} /><Route path="/diaspora/messages" component={MessagesPage} /><Route path="/diaspora/research" component={isLaunchFeatureEnabled("diaspora") ? ResearchCenterPage : DeferredDiasporaPage} /><Route path="/diaspora/preserve" component={isLaunchFeatureEnabled("diaspora") ? PreserveCulturePage : DeferredDiasporaPage} /><Route path="/diaspora/timeline" component={isLaunchFeatureEnabled("familyLegacy") ? LegacyTimelinePage : DeferredFamilyLegacyPage} /><Route path="/diaspora" component={isLaunchFeatureEnabled("diaspora") ? DiasporaDashboardPage : DeferredDiasporaPage} /><Route component={NotFound} />
  </Switch></Suspense></div></ErrorBoundary>{showShell && !hideGlobalAppNav && <BottomNav />}{showShell && !hideGlobalAppNav && <DesktopSidebar />}</>;
}

function FocusRefresh() { const queryClient = useQueryClient(); useEffect(() => { const refresh = () => { if (!document.hidden) void queryClient.invalidateQueries(); }; window.addEventListener("focus", refresh); document.addEventListener("visibilitychange", refresh); return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); }; }, [queryClient]); return null; }

function AppContent() {
  useServiceWorkerUpdate();
  useBuildUpdateNotice();
  const [isBuildRoute] = useRoute("/build");
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  const normalizedPathname = pathname;
  useEffect(() => { if (typeof window === "undefined" || true || normalizedPathname === pathname) return; const nextUrl = `${normalizedPathname}${window.location.search}${window.location.hash}`; window.history.replaceState(window.history.state, "", nextUrl); window.dispatchEvent(new PopStateEvent("popstate")); }, [normalizedPathname, pathname]);
  if (isBuildRoute) return <Redirect to="/community/moments?composer=1&source=camera" replace />;
  if (normalizedPathname === "/status" || normalizedPathname.endsWith("/status")) return <Suspense fallback={<PageFallback />}><StatusPage /></Suspense>;
  if (normalizedPathname === "/cancellation-terms") return <Suspense fallback={<PageFallback />}><CancellationTermsPage /></Suspense>;
  const publicSlug = publicPageSlugForPathname(normalizedPathname);
  if (publicSlug && PUBLIC_PAGE_SLUGS.includes(publicSlug)) return <Suspense fallback={<PageFallback />}><PublicPage slug={publicSlug as "about" | "how-it-works" | "help" | "safety" | "support" | "terms" | "privacy"} /></Suspense>;
  if (normalizedPathname === "/impact" || normalizedPathname.startsWith("/impact/")) return <Suspense fallback={<PageFallback />}><CountyImpactPage /></Suspense>;
  return <><FocusRefresh /><AppShell /><NiaGlobal /></>;
}

function RoutedApp() {
  const [location] = useLocation();

  // Track the last non-Messages screen so Messages' "Back to Niakofa app"
  // returns there instead of always landing on the root map.
  useEffect(() => {
    if (typeof window === "undefined") return;
    noteLocationChange(`${window.location.pathname}${window.location.search}`);
  }, [location]);
  const pathname = (typeof window !== "undefined" ? window.location.pathname : location)
    .replace(/\/+$/, "") || "/";
  const isKidsHome = pathname === "/kids";
  const isWarForMarsAbout = pathname === "/kids/wfm/about";

  const isDeferredKidsPath = !isLaunchFeatureEnabled("kids") && (isKidsHome || pathname.startsWith("/kids/"));

  useEffect(() => {
    if (!isLaunchFeatureEnabled("kids")) return;
    if (!isKidsHome && !isWarForMarsAbout) return;

    const page = isWarForMarsAbout
      ? {
          title: "About War for Mars | Niakofa Kids",
          description: "Project details and family guidance for War for Mars, a featured game in Niakofa Kids.",
          path: "/kids/wfm/about",
        }
      : {
          title: "Niakofa Kids | Big-hearted little worlds",
          description: "Discover Niakofa Kids, a family destination shaped by curiosity, kindness, imagination, and community.",
          path: "/kids/",
        };
    document.title = page.title;
    document.querySelector('meta[name="description"]')?.setAttribute("content", page.description);
    document.querySelector('meta[property="og:title"]')?.setAttribute("content", page.title);
    document.querySelector('meta[property="og:description"]')?.setAttribute("content", page.description);
    document.querySelector('meta[property="og:url"]')?.setAttribute("content", `https://niakofa.com${page.path}`);

    let canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.rel = "canonical";
      document.head.append(canonical);
    }
    canonical.href = `https://niakofa.com${page.path}`;
  }, [isKidsHome, isWarForMarsAbout]);

  if (isDeferredKidsPath) return <DeferredKidsPage />;
  if (isKidsHome) return isLaunchFeatureEnabled("kids") ? <KidsHomePage /> : <DeferredKidsPage />;
  if (isWarForMarsAbout) return isLaunchFeatureEnabled("kids") ? <WarForMarsLandingPage /> : <DeferredKidsPage />;

  return (
    <AppProvider>
      <SpiritEnvironmentProvider>
        <AppContent />
        <Toaster />
      </SpiritEnvironmentProvider>
    </AppProvider>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          {/* Master-board pattern border framing the top of every screen. */}
          <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--app-top" />
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <RoutedApp />
          </WouterRouter>
        </TooltipProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
