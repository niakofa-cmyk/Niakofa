// Viewers must never receive embedded location metadata. Every derived
// photo/video variant is re-encoded with source metadata dropped; photo
// orientation is baked into pixels by FFmpeg autorotation before stripping.
export function cleanedPhotoArgs(input: string, output: string): string[] {
  return [
    "-y", "-i", input,
    "-map_metadata", "-1", "-map_chapters", "-1",
    "-frames:v", "1", "-q:v", "2", output,
  ];
}

export function stripMetadataArgs(): string[] {
  return ["-map_metadata", "-1", "-map_chapters", "-1"];
}
