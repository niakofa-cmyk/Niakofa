import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const circlesPath = new URL("../routes/audio-circles.ts", import.meta.url);
const recordingsPath = new URL("../routes/circle-recordings.ts", import.meta.url);
const heartbeatPath = new URL("../routes/circle-heartbeat.ts", import.meta.url);
const locationPath = new URL("../routes/circle-location.ts", import.meta.url);

// Starting, joining, chatting, media tokens, and recording
// authorize/start/finalize already required an approved account, but the
// in-session powers mounted requireAuth only — so a host/moderator/participant
// whose account was denied after joining kept end/mute/kick/promote/co-host,
// session settings, legacy recording upload/metadata, the participant list,
// and archived-recording playback. Leaving, unfollowing, blocking, and
// reporting stay open (exit/safety), as does recording consent
// acknowledgment. Discovery reads (list/recommended/trending/nearby) also
// require approved: they carry live-session title, host name, topic, and
// description to any authenticated account.
describe("audio circle approved-account guard", () => {
  it("requires an approved account for in-session powers and playback", async () => {
    const src = await fs.readFile(circlesPath, "utf8");
    const guarded = [
      /router\.get\("\/audio-circles\/:id", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/end", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/hand", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/promote", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/demote", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/assign-cohost", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/remove-cohost", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/mute", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/mute-all", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/kick", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/lower-all-hands", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/react", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/recording", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/recording-upload", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circle-sessions\/:id\/recording-url", requireAuth, requireApproved,/,
      /router\.patch\("\/audio-circle-sessions\/:id\/recording-metadata", requireAuth, requireApproved,/,
      /router\.get\("\/audio-circles\/:id\/recordings", requireAuth, requireApproved,/,
      /router\.patch\("\/audio-circle-sessions\/:id\/settings", requireAuth, requireApproved,/,
      /router\.post\("\/audio-circles\/:id\/follow", requireAuth, requireApproved,/,
      /router\.get\("\/audio-circles", requireAuth, requireApproved, generalApiLimiter,/,
      /router\.get\("\/audio-circles\/recommended", requireAuth, requireApproved, generalApiLimiter,/,
      /router\.get\("\/audio-circles\/trending", requireAuth, requireApproved, generalApiLimiter,/,
      /router\.get\("\/audio-circles\/nearby", requireAuth, requireApproved, generalApiLimiter,/,
    ];
    for (const pattern of guarded) {
      expect(src).toMatch(pattern);
    }

    const heartbeat = await fs.readFile(heartbeatPath, "utf8");
    expect(heartbeat).toMatch(
      /router\.post\("\/audio-circle-sessions\/:id\/heartbeat", requireAuth, requireApproved,/,
    );

    // Location context promotes a verified neighborhood Spiral and reports
    // reviewed-geometry status for a GPS point — discovery-grade data, so
    // it matches discovery/detail/join and the per-Spiral location-check.
    const location = await fs.readFile(locationPath, "utf8");
    expect(location).toMatch(
      /"\/audio-circles\/location-context",\s+requireAuth,\s+requireApproved,/,
    );
    expect(location).toMatch(
      /"\/audio-circles\/:id\/location-check",\s+requireAuth,\s+requireApproved,/,
    );

    const recordings = await fs.readFile(recordingsPath, "utf8");
    // Current-recording state (id/status/missing-consent count) is session
    // visibility like the participant list; a denied-after-joining account
    // loses it, while consent acknowledgment below stays open.
    expect(recordings).toMatch(
      /"\/audio-circle-sessions\/:id\/recording\/current",\s+requireAuth,\s+requireApproved,/,
    );
    expect(recordings).toMatch(
      /"\/audio-circle-sessions\/:sessionId\/recording\/:recordingId\/playback-url",\s+requireAuth,\s+requireApproved,/,
    );
    expect(recordings).toMatch(
      /router\.get\("\/audio-circle-recording-assets", requireAuth, requireApproved,/,
    );
  });

  it("keeps exit, safety, own-follows, and consent routes open", async () => {
    const src = await fs.readFile(circlesPath, "utf8");
    const open = [
      /router\.get\("\/audio-circles\/followed", requireAuth, generalApiLimiter,/,
      /router\.post\("\/audio-circle-sessions\/:id\/leave", requireAuth, generalApiLimiter,/,
      /router\.post\("\/audio-circles\/:id\/unfollow", requireAuth, generalApiLimiter,/,
      /router\.post\("\/audio-circle-sessions\/:id\/block", requireAuth, generalApiLimiter,/,
      /router\.post\("\/audio-circle-sessions\/:id\/report", requireAuth, generalApiLimiter,/,
    ];
    for (const pattern of open) {
      expect(src).toMatch(pattern);
    }

    const recordings = await fs.readFile(recordingsPath, "utf8");
    expect(recordings).toMatch(
      /"\/audio-circle-sessions\/:sessionId\/recording\/:recordingId\/consent",\s+requireAuth,\s+generalApiLimiter,/,
    );
  });
});
