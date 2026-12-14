import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The Simli face video is close to square, the interviewer tile is wide and short on laptops. With object-fit: cover the
// head or chin was cut off (1280x720: 39% of the frame height shown). The whole frame must always be visible.
const root = path.join(import.meta.dirname, "..", "..");
const hosted = readFileSync(path.join(root, "src/lib/avatar/hosted.ts"), "utf8");
const videoStyle = /video\.style\.cssText = "([^"]+)"/.exec(hosted)?.[1] ?? "";

describe("hosted avatar video fit (lt-b)", () => {
  it("mounts the video with object-fit: contain, never cover", () => {
    expect(videoStyle).not.toBe("");
    expect(videoStyle).toContain("object-fit:contain");
    expect(videoStyle).not.toMatch(/object-fit:\s*(cover|fill|none)/);
  });

  it("keeps the video filling the tile box so contain can centre the whole frame", () => {
    expect(videoStyle).toMatch(/width:100%/);
    expect(videoStyle).toMatch(/height:100%/);
  });
});
