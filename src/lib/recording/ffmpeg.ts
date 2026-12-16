import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

let resolved: string | null | undefined;

/**
 * The ffmpeg binary: FFMPEG_PATH when set (the Docker image sets it to the distribution's ffmpeg), else the binary the
 * ffmpeg-static package downloaded at install, else "ffmpeg" on the PATH if there is one. Null: none found.
 */
export function ffmpegPath(): string | null {
  if (resolved !== undefined) return resolved;
  const fromEnv = process.env.FFMPEG_PATH?.trim();
  if (fromEnv) return (resolved = existsSync(fromEnv) ? fromEnv : null);
  // The binary is found by its path, not by require("ffmpeg-static"): a require would put the 45 MB package into every
  // server function. Only the routes that run ffmpeg ship it (outputFileTracingIncludes in next.config.ts).
  const bundled = path.join(/* turbopackIgnore: true */ process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");
  if (existsSync(/* turbopackIgnore: true */ bundled)) return (resolved = bundled);
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (dir && existsSync(`${dir}/ffmpeg`)) return (resolved = `${dir}/ffmpeg`);
  }
  return (resolved = null);
}

/** Runs ffmpeg with the given arguments. Rejects with ffmpeg's last lines of output on failure. */
export async function ffmpeg(args: string[], timeoutMs = 120_000): Promise<void> {
  const bin = ffmpegPath();
  if (!bin) throw new Error("ffmpeg is not available");
  try {
    await run(bin, ["-hide_banner", "-nostdin", "-v", "error", "-y", ...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    const e = error as { stderr?: string; code?: number | string; signal?: string | null; killed?: boolean };
    const stderr = (e.stderr ?? "").trim().split("\n").slice(-3).join(" | ");
    // With no output the command line says nothing: the exit code or the signal says why (a timeout, or a frozen instance).
    const how = e.signal ? `killed by ${e.signal}${e.killed ? " (timeout)" : ""}` : `exit code ${e.code ?? "unknown"}`;
    throw new Error(`ffmpeg failed (${how})${stderr ? `: ${stderr}` : ""}`);
  }
}

/** The streams in a file, from ffmpeg's own description of its input (ffprobe is not shipped with ffmpeg-static). */
export async function probe(file: string): Promise<{ video: string | null; audio: string | null }> {
  const bin = ffmpegPath();
  if (!bin) throw new Error("ffmpeg is not available");
  // With no output ffmpeg exits non-zero after printing the input's streams.
  const out = await run(bin, ["-hide_banner", "-nostdin", "-i", file], { timeout: 30_000 }).then(
    (r) => r.stderr,
    (error: { stderr?: string }) => error.stderr ?? "",
  );
  const video = /Stream #[^\n]*Video: ([a-z0-9_]+)/i.exec(out)?.[1]?.toLowerCase() ?? null;
  const audio = /Stream #[^\n]*Audio: ([a-z0-9_]+)/i.exec(out)?.[1]?.toLowerCase() ?? null;
  return { video, audio };
}
