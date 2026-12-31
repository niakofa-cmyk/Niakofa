import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";
import { basicsEn, basicsEs } from "../../locales/basics";

const src = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const FILES = [
  "pages/settings.tsx", "pages/dashboard.tsx", "pages/map.tsx", "lib/appNavItems.ts",
  "components/DesktopSidebar.tsx", "components/MobileNavDrawer.tsx", "components/BottomNav.tsx",
  "pages/onboarding.tsx", "components/community/CommunityHomeView.tsx",
  "components/community/CommunityPeopleView.tsx", "components/community/CommunityNotificationsPage.tsx",
   "components/community/CommunityResourcesView.tsx", "components/community/StoryShareSheet.tsx",
   "components/community/CommunityExchangeView.tsx",
   "components/community/CommunityExchangeSparks.tsx",
   "components/community/CommunityExchangeSparkComposer.tsx",
   "components/community/ExchangeListingMedia.tsx",
   "components/community/CommunityMomentsExperience.tsx",
   "components/community/CommunityHomeLaunchPanel.tsx",
   "components/community/CommunitySocialShell.tsx",
   "components/community/CommunityMoreDirectory.tsx",
   "components/community/CreatorInsightsPanel.tsx",
   "components/community/CommunityStoryRail.tsx",
    "components/community/CommunityStoryVisual.tsx",
    "components/community/CommunityStoryRailOverlays.tsx",
    "components/community/StoryCameraRecorder.tsx",
   "components/community/CommunityMomentsUploader.tsx",
   "components/community/StoryEditorCanvas.tsx",
   "components/studio/MediaStudio.tsx",
   "components/studio/DescribePanel.tsx",
   "components/studio/TrimPanel.tsx",
  "pages/request-detail.tsx", "pages/request-track.tsx", "components/RequestLifecycleTimeline.tsx",
  "components/request/ArrivalState.tsx", "components/request/NavigationContext.tsx",
  "components/request/PaymentPrompt.tsx", "pages/messages.tsx",
  "components/InAppChat.tsx", "components/messages/ConversationHeader.tsx",
  "components/messages/ConversationInfoPanel.tsx", "components/messages/ConversationList.tsx",
  "components/messages/ConversationThread.tsx", "components/messages/MessageComposerWithAttachments.tsx",
   "components/messages/MessengerMobileHome.tsx", "components/messages/ExchangePickupContextPanel.tsx",
   "pages/profile.tsx", "pages/wallet.tsx", "pages/request-new.tsx", "pages/business-apply.tsx",
];
/** Excluded areas that stay in English. */
const ENGLISH_ONLY = new Set(["Niakofa Kids", "AI Assistant (Nia)", "Niakofa"]);
const DYNAMIC_KEYS = [
  "Add a video",
  "response.",
  "Start with what",
  "you have.",
  "Choose a video",
  "Choose from your device",
  "Select a video response",
  "Add photos or videos in your chosen order",
  "Close Spark creator",
  "Go back to editing",
  "Create a moment for your neighbors",
  "Shape your moment",
  "Choose who can see it",
  "Open {{name}}'s Sparks",
  "Choose a photo, a video, or a few words. Your camera stays off until you choose to use it.",
  "Choose a video",
  "Choose from your device",
  "Select a video response",
  "Add photos or videos in your chosen order",
  "{{count}} selected for your Spark",
  "Remove media {{number}}",
  "Select media {{number}}",
  "Replies are off",
  "Reply to this Spark…",
  "Camera reel stitching failed{{code}}. The original clips are still available in this Moment.",
  "Exchange Spark · up to 60 seconds",
  "Moments Spark · up to 180 seconds, in 60-second clips",
  "Switch to front camera",
  "Switch to back camera",
  "Turn torch off",
  "Turn torch on",
  "Pause recording",
  "Resume recording",
  "Retake Spark video",
  "Retake Spark photo",
  "Opening camera…",
  "Switch to front camera",
  "Switch to back camera",
  "Turn torch off",
  "Turn torch on",
  "Pause recording",
  "Resume recording",
  "Playback was blocked by your browser. Use the video controls to try again.",
  "The recorded clip preview could not be loaded. Retake it or choose another video.",
  "Camera or microphone permission was denied. Allow access in your browser settings and try again.",
  "No camera or microphone was found on this device.",
  "The camera or microphone is in use by another app. Close it and try again.",
  "This device cannot use the requested camera. Try another camera.",
  "Camera access could not be started. Try again.",
  "Next, review {{count}} items",
  "{{used}} of {{total}}",
  "{{kind}} {{number}}{{duration}}",
  "Also save the full originals as a private Family Story. Your Moment will use the earliest clips that fit {{duration}}.",
  "Fix now ({{count}} to go)",
  "Discard {{count}} items and unsaved changes?",
  "{{duration}} kept",
  "{{kind}} {{number}}",
  "Details for {{label}}",
  "Details · {{label}}",
  "{{length}}/{{maximum}} · Read aloud to people using screen readers.",
  "Cover frame · {{time}}",
  "Moments can include up to {{count}} media files.",
  "Add alternative text for {{file}} before uploading.",
  "Remove {{file}}",
  "{{count}} added · {{used}} of {{total}}",
  "{{count}} seconds left",
  "Active",
  "Paused",
  "Capture mode",
  "Spark Studio",
  "Shrink Spark element",
  "Grow Spark element",
  "Rotate Spark element",
  "Delete Spark element",
  "Undo Spark edit",
  "Redo Spark edit",
  "No effect",
  "Warm",
  "Contrast",
  "Black and white",
  "Vignette",
  "{{total}} / {{cap}} video seconds recorded · {{remaining}} seconds remaining",
  "Preview {{clips}} of {{max}} clips · {{total}} / {{cap}} video seconds recorded · {{remaining}} seconds remaining",
  "{{total}} of {{cap}} seconds recorded",
  "Switching cameras…",
  "Recording",
  "Recording paused",
  "Choose video response clips",
  "Choose Spark media",
  "Keep this tab open or try editing again to save.",
  "Creator captions",
  "Spark photo attachment {{number}}",
  "Spark video attachment {{number}}",
  "Spark media sequence",
  "Preview Spark item {{number}}",
  "Delete {{name}} template",
  "Describe photo {{position}} for people who can't see it.",
  "Describe video {{position}} for people who can't see it.",
  "Photo {{position}}: keep the description to {{maximum}} characters.",
  "Video {{position}}: keep the description to {{maximum}} characters.",
  "Video {{position}} captions: {{problem}}",
  "Add no more than 10 Moment tags.",
  "Tags must be 1–30 letters, numbers, or hyphens.",
  "Moment tags must be unique.",
  "Video captions must be 64 KiB or smaller.",
  "Video captions contain unsupported control characters.",
  "Caption cues need a WEBVTT header.",
  "Add between 1 and 100 caption cues.",
  "Each caption cue needs a valid start/end time and text.",
  "Caption cue times must be increasing and within this video (up to 180 seconds).",
  "Caption cue text must be plain text, up to 500 characters per cue.",
  "Check your tags.",
  "Choose a valid trim range.",
  "The trim cannot start before the video.",
  "Keep at least 1 second.",
  "The trim cannot end after the video.",
  "Only videos can be trimmed.",
  "Fast trimming is not supported on this device.",
  "The trim tool could not be loaded.",
  "This video format cannot be trimmed here.",
  "Trim cancelled.",
  "Trimming produced no video.",
  "The video could not be trimmed.",
  "This browser trims in real time, so it takes as long as the clip.",
  "Add a photo or video first.",
  "An item is larger than 64 MB.",
  "Moment video clips must be verified and 60 seconds or shorter.",
  "The first video is longer than 3 minutes. Trim it, or save it privately as a Family Story.",
  "Over 3 minutes: your Moment uses the earliest clips that fit. Originals are never changed.",
  "Join or create a Family Space to keep originals privately.",
  "Family Story items must be 20 MB or smaller.",
  "MOV videos are not supported. Choose an MP4 or WebM video.",
  "Choose a JPEG, PNG, WebP, GIF, MP4, WebM, MP3, OGG, or WAV file.",
  "Media must be between 1 byte and 64 MiB.",
  "Creating your Spark draft…",
  "Preparing secure upload…",
  "Retrying upload ({{attempt}} of {{maximum}})…",
  "Checking your video…",
  "Processing video…",
  "Publishing…",
  "Connect an Exchange listing",
  "optional",
  "Could not load listings.",
  "Retry",
  "Loading listings…",
  "No listing connected",
  "No active listings available",
  "Saved listing (no longer active)",
  "The full original is safely saved in Family Stories.",
  "Video trimming is not supported.",
  "Choose an MP3, OGG, or WAV music file.",
  "This video preview could not be loaded. Try selecting the clip again or choose another video.",
  "This Spark is already posted. Retry its camera stitching before publishing another Spark.",
  "Wait for video trimming to finish before publishing.",
  "Add a photo, video, or a few words before publishing.",
  "Choose a Family Space for the private Family Story copy, or turn the option off.",
  "Spark posted but stitching is pending. The saved ordered camera assets are incomplete; the draft is kept open so you can try again.",
  "Spark posted, but stitching is pending. The recovery draft could not be saved locally. Keep this Studio open and retry again.",
  "Saving the full original in Family Stories…",
  "Creating your Exchange Spark…",
  "Checking your saved Exchange draft…",
  "Retrying video processing…",
  "Uploading video…",
  "Processing video…",
  "Publishing Spark…",
  "Retrying camera clip stitching…",
  "Destination is not available.",
  "this Hub's members",
  "your approved community",
  "Confirm: {{audience}} can see this Spark for 24 hours. Text-only Spark.",
  "Confirm: {{audience}} can see this Spark for 24 hours. {{count}} media item in your chosen order.",
  "Confirm: {{audience}} can see this Spark for 24 hours. {{count}} media items in your chosen order.",
];

function markedStrings(source: string): string[] {
  return [...source.matchAll(/\b(?:tx|k|ui)\(\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!) as string);
}

describe("Spanish basics", () => {
  for (const file of FILES) {
    it(`has Spanish for every marked string in ${file}`, () => {
      const marked = markedStrings(src(file));
      expect(marked.length).toBeGreaterThan(0);
      expect(marked.filter((s) => !(s in basicsEs) && !ENGLISH_ONLY.has(s))).toEqual([]);
    });
  }

  it("keeps the same placeholders in every translation", () => {
    const slots = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort();
    for (const [english, spanish] of Object.entries(basicsEs)) expect(slots(spanish)).toEqual(slots(english));
  });

  it("registers every source string in both English and Spanish resources", () => {
    expect(Object.keys(basicsEn).sort()).toEqual(Object.keys(basicsEs).sort());
    for (const english of Object.keys(basicsEs)) expect(basicsEn[english]).toBe(english);
  });

  it("keeps deferred Hub Moment surfaces in English", () => {
    expect(src("components/community/CommunityStoryRail.tsx")).toContain("if (hubId === null) return tx(k(source), values);");
    expect(src("components/studio/MediaStudio.tsx")).toContain("if (scope.hubId === null) return tx(k(source), values);");
    expect(src("components/studio/MediaStudio.tsx")).toContain("translate={ui}");
    expect(src("components/community/CommunityMomentsUploader.tsx")).toContain("contextKind !== \"hub\" && contextKind !== \"hub_moment\"");
    expect(src("components/community/CommunityStoryRail.tsx")).toContain("translate={ui}");
  });

  it("has Spanish labels for conditional Spark composer branches", () => {
    expect(DYNAMIC_KEYS.filter((key) => !(key in basicsEs))).toEqual([]);
  });

  it("translates the community dock and Spirals, and keeps Home/Dashboard distinct", () => {
    // Item 12(a): the community dock rendered hard-coded English while the
    // sidebar translated, "Spirals" stayed English, and the sidebar showed
    // two "Inicio" entries (Home and Dashboard).
    for (const label of ["Home", "Moments", "People", "Exchange", "Profile"]) {
      expect(basicsEs[label]).toBeTruthy();
      expect(basicsEs[label]).not.toBe(label);
    }
    expect(basicsEs["Spirals"]).toBe("Espirales");
    expect(basicsEs["Dashboard"]).not.toBe(basicsEs["Home"]);
    const shell = src("components/community/CommunitySocialShell.tsx");
    expect(shell).toContain("tx(item.label)");
    expect(shell).not.toContain('<span>{item.label}</span>');
    expect(src("i18n.ts")).toContain('circles: "Espirales"');
  });

  it("leaves payment type names in English", () => {
    for (const [english, spanish] of Object.entries(basicsEs)) {
      for (const name of ["Pay Now", "Pay It Forward", "Goodwill"]) {
        if (english.includes(name)) expect(spanish).toContain(name);
      }
    }
  });

  it("localizes business account states and keeps form controls accessible", () => {
    const source = src("pages/business-apply.tsx");
    const legalName = "Legal business name";
    const displayName = "Display name";
    const preservedTerm = "Submit your application below. An admin reviews it within 1–2 business days. Once approved, your team can post requests on behalf of your organization — Pay It Forward is disabled for business requests.";

    expect(markedStrings(source)).toContain(legalName);
    expect(markedStrings(source)).toContain(displayName);
    expect(basicsEs[preservedTerm]).toContain("Pay It Forward");
    expect(source).toContain('htmlFor="business-legal-name"');
    expect(source).toContain('id="business-legal-name"');
    expect(source).toContain('htmlFor="business-display-name"');
    expect(source).toContain('id="business-display-name"');
    expect(source).toContain('aria-label={tx("Back to profile")}');
    expect(source).toContain('aria-pressed={role === r}');
    expect(source).toContain("flex-1 min-h-11 py-2");
    expect(source).toContain('role="status" aria-live="polite"');
  });

  it("leaves the user-approved onboarding trust-policy paragraph unchanged", () => {
    const source = src("pages/onboarding.tsx");
    const paragraph = "Niakofa uses a trust tier system. The more you help, the higher your tier — unlocking emergency requests and community recognition.";
    expect(source).toContain(paragraph);
    expect(markedStrings(source)).not.toContain(paragraph);
  });

  it("clears the language on logout and sets the document language", () => {
    expect(src("i18n.ts")).toContain('removeItem("niakofa_lang")');
    for (const file of ["lib/AppContext.tsx", "pages/profile.tsx", "pages/pending-approval.tsx"]) {
      expect(src(file)).toContain("clearSessionLanguage();");
    }
    expect(src("i18n.ts")).toContain("document.documentElement.lang");
  });
});
