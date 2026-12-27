import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanedPhotoArgs, stripMetadataArgs } from "../lib/media-privacy";
import { mediaJobsForType } from "../lib/media-platform";
import { getMediaToolPaths } from "../lib/mediaCapabilities";

const { ffmpeg, ffprobe } = getMediaToolPaths();
const missing = [ffmpeg, ffprobe].some((tool) => spawnSync(tool, ["-version"]).error);
const suite = missing ? describe.skip : describe;

// 40x20 JPEG, EXIF orientation 6, GPS 32.75N 97.316W (synthetic).
const GPS_JPEG_B64 =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/4QCURXhpZgAATU0AKgAAAAgAAgESAAMAAAABAAYAAIglAAQAAAABAAAAJgAAAAAABAABAAIAAAACTgAAAAACAAUAAAADAAAAXAADAAIAAAACVwAAAAAEAAUAAAADAAAAdAAAAAAAAAAgAAAAAQAAAC0AAAABAAAAAAAAAAEAAABhAAAAAQAAABMAAAABAAAAAAAAAAH/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCOiiivmj7AKKKKACiiigAooooAKKKKACiiigD/2Q==";

describe("media GPS privacy", () => {
  it("requires a cleaned variant job before a photo is ready", () => {
    expect(mediaJobsForType("photo")).toEqual(["probe", "thumbnail", "transcode"]);
  });

  suite("real FFmpeg", () => {
    it("strips EXIF/GPS from the full-size photo variant, orientation baked in", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "niakofa-gps-"));
      try {
        const input = path.join(dir, "in.jpg");
        const output = path.join(dir, "variant.jpg");
        await writeFile(input, Buffer.from(GPS_JPEG_B64, "base64"));
        execFileSync(ffmpeg, cleanedPhotoArgs(input, output), { stdio: "ignore" });
        const bytes = await readFile(output);
        expect(bytes.includes(Buffer.from("Exif"))).toBe(false);
        const probe = execFileSync(ffprobe, [
          "-v", "error", "-show_entries", "stream=width,height",
          "-of", "csv=p=0", output,
        ]).toString().trim();
        // Orientation 6 on 40x20 => displayed 20x40.
        expect(probe).toBe("20,40");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("strips location metadata when music is mixed into a video", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "niakofa-gps-video-"));
      try {
        const input = path.join(dir, "in.mp4");
        const music = path.join(dir, "music.m4a");
        const output = path.join(dir, "variant-mixed.mp4");
        execFileSync(ffmpeg, [
          "-y", "-f", "lavfi", "-i", "color=c=blue:s=64x64:r=10", "-t", "1",
          "-metadata", "location=+32.7500-097.3160/",
          "-c:v", "libx264", "-pix_fmt", "yuv420p", input,
        ], { stdio: "ignore" });
        execFileSync(ffmpeg, [
          "-y", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1", "-c:a", "aac", music,
        ], { stdio: "ignore" });
        execFileSync(ffmpeg, [
          "-y", "-i", input, "-stream_loop", "-1", "-i", music,
          "-map", "0:v:0", "-map", "1:a:0", ...stripMetadataArgs(),
          "-c:v", "copy", "-c:a", "aac", "-shortest", output,
        ], { stdio: "ignore" });
        const bytes = await readFile(output);
        expect(bytes.includes(Buffer.from("32.7500"))).toBe(false);
        expect(bytes.includes(Buffer.from("location"))).toBe(false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
});
