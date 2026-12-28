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
  "pages/profile.tsx", "pages/wallet.tsx", "pages/request-new.tsx",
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
  "Spark media sequence",
  "Preview Spark item {{number}}",
  "Delete {{name}} template",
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

  it("has Spanish labels for conditional Spark composer branches", () => {
    expect(DYNAMIC_KEYS.filter((key) => !(key in basicsEs))).toEqual([]);
  });

  it("leaves payment type names in English", () => {
    for (const [english, spanish] of Object.entries(basicsEs)) {
      for (const name of ["Pay Now", "Pay It Forward", "Goodwill"]) {
        if (english.includes(name)) expect(spanish).toContain(name);
      }
    }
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
