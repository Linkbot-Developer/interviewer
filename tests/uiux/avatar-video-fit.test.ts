import { describe, expect, it } from "vitest";
import { readSource } from "./read-source";

const videoStyle = /video\.style\.cssText = "([^"]+)"/.exec(readSource("src/lib/avatar/hosted.ts"))?.[1] ?? "";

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
