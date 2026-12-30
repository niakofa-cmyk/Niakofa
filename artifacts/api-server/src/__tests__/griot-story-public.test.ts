import { describe, expect, it } from "@jest/globals";
import {
  coarseGriotCoordinate,
  serializeGriotStoryForViewer,
  serializeGriotStoryPublic,
} from "../lib/griot-story-public";

const story = {
  id: 7,
  author_id: 42,
  title: "Grandmother's crossing",
  lat: 32.755512,
  lng: -97.330765,
  moderation_status: "approved",
  moderation_reason: "internal note",
  visibility: "public" as const,
};

describe("griot story public privacy", () => {
  it("coarsens coords and strips author_id/moderation_reason for the public", () => {
    const out = serializeGriotStoryPublic(story);
    expect(out.lat).toBe(32.76);
    expect(out.lng).toBe(-97.33);
    expect(out).not.toHaveProperty("author_id");
    expect(out).not.toHaveProperty("moderation_reason");
    expect(out.title).toBe("Grandmother's crossing");
  });
  it("keeps exact location and author_id for the author and admins only", () => {
    expect(serializeGriotStoryForViewer(story, 42)).toEqual(story);
    expect(serializeGriotStoryForViewer(story, 9, true)).toEqual(story);
    const other = serializeGriotStoryForViewer(story, 9);
    expect(other).not.toHaveProperty("author_id");
    expect((other as typeof story).lat).toBe(32.76);
    const anon = serializeGriotStoryForViewer(story, null);
    expect(anon).not.toHaveProperty("author_id");
  });
  it("handles missing coordinates", () => {
    expect(coarseGriotCoordinate(null)).toBeNull();
    expect(coarseGriotCoordinate(undefined)).toBeNull();
    expect(serializeGriotStoryPublic({ ...story, lat: null, lng: null }).lat).toBeNull();
  });
});
