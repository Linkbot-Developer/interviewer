import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

let resolved: string | null | undefined;

/** The ffmpeg binary: FFMPEG_PATH, else the ffmpeg-static binary, else ffmpeg on the PATH. Null when none is found. */
export function ffmpegPath(): string | null {
  if (resolved !== undefined) return resolved;
  const fromEnv = process.env.FFMPEG_PATH?.trim();
  if (fromEnv) return (resolved = existsSync(fromEnv) ? fromEnv : null);
  const bundled = path.join(/* turbopackIgnore: true */ process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");
  if (existsSync(/* turbopackIgnore: true */ bundled)) return (resolved = bundled);
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (dir && existsSync(`${dir}/ffmpeg`)) return (resolved = `${dir}/ffmpeg`);
  }
  return (resolved = null);
}

function requireFfmpeg(): string {
  const bin = ffmpegPath();
  if (!bin) throw new Error("ffmpeg is not available");
  return bin;
}

/** Runs ffmpeg with these arguments. On failure, rejects with the exit reason and ffmpeg's last lines of output. */
export async function ffmpeg(args: string[], timeoutMs = 120_000): Promise<void> {
  const bin = requireFfmpeg();
  try {
    await run(bin, ["-hide_banner", "-nostdin", "-v", "error", "-y", ...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    const e = error as { stderr?: string; code?: number | string; signal?: string | null; killed?: boolean };
    const stderr = (e.stderr ?? "").trim().split("\n").slice(-3).join(" | ");
    const how = e.signal ? `killed by ${e.signal}${e.killed ? " (timeout)" : ""}` : `exit code ${e.code ?? "unknown"}`;
    throw new Error(`ffmpeg failed (${how})${stderr ? `: ${stderr}` : ""}`);
  }
}

/** The codec of a file's first video and first audio stream, null for a stream it lacks. */
export async function probe(file: string): Promise<{ video: string | null; audio: string | null }> {
  const bin = requireFfmpeg();
  const out = await run(bin, ["-hide_banner", "-nostdin", "-i", file], { timeout: 30_000 }).then(
    (r) => r.stderr,
    (error: { stderr?: string }) => error.stderr ?? "",
  );
  const video = /Stream #[^\n]*Video: ([a-z0-9_]+)/i.exec(out)?.[1]?.toLowerCase() ?? null;
  const audio = /Stream #[^\n]*Audio: ([a-z0-9_]+)/i.exec(out)?.[1]?.toLowerCase() ?? null;
  return { video, audio };
}
