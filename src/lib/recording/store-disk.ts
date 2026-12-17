// The disk recording store: files under RECORDING_DIR, or data/recordings by default.

import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { ReadResult, RecordingStore } from "./store";
import { assertPath } from "./store-paths";

const diskRoot = () => path.resolve(/* turbopackIgnore: true */ process.env.RECORDING_DIR?.trim() || "data/recordings");

function diskFile(p: string): string {
  const root = diskRoot();
  const full = path.resolve(root, assertPath(p));
  if (!full.startsWith(root + path.sep)) throw new Error("recording store: refused path");
  return full;
}

/** A prefix ("rec/<id>/") as a directory under the root. */
function diskDir(prefix: string): string {
  if (!prefix.endsWith("/")) throw new Error("recording store: refused path");
  return diskFile(prefix);
}

/** Parses "bytes=a-b" (one range). Null when absent or not satisfiable. */
export function parseRange(range: string | null | undefined, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? "");
  if (!m || (m[1] === "" && m[2] === "")) return null;
  const start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end };
}

const TYPES: Record<string, string> = { mp4: "video/mp4", m4s: "video/mp4", webm: "video/webm" };
const contentTypeOf = (p: string) => TYPES[p.split(".").pop() ?? ""] ?? "application/octet-stream";

/** Writes `p` through a temporary file beside it, renamed into place on success and removed on failure. */
async function writeThroughTemp<T>(p: string, tmpSuffix: string, fill: (tmp: string) => Promise<T>): Promise<T> {
  const target = diskFile(p);
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}${tmpSuffix}`;
  try {
    const result = await fill(tmp);
    await rename(tmp, target);
    return result;
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

export class DiskStore implements RecordingStore {
  readonly kind = "disk" as const;

  async head(p: string) {
    try {
      const s = await stat(/* turbopackIgnore: true */ diskFile(p));
      return { size: s.size, contentType: contentTypeOf(p) };
    } catch {
      return null;
    }
  }

  async read(p: string, range?: string | null): Promise<ReadResult | null> {
    const file = diskFile(p);
    if (!existsSync(/* turbopackIgnore: true */ file)) return null;
    const size = statSync(/* turbopackIgnore: true */ file).size;
    const r = parseRange(range, size);
    const stream = createReadStream(/* turbopackIgnore: true */ file, r ?? undefined);
    return {
      body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
      status: r ? 206 : 200,
      contentType: contentTypeOf(p),
      contentLength: r ? r.end - r.start + 1 : size,
      contentRange: r ? `bytes ${r.start}-${r.end}/${size}` : null,
    };
  }

  async download(p: string, dest: string) {
    await pipeline(createReadStream(/* turbopackIgnore: true */ diskFile(p)), createWriteStream(dest));
  }

  async write(p: string, file: string) {
    await writeThroughTemp(p, `.${randomBytes(6).toString("hex")}.part`, (tmp) => pipeline(createReadStream(file), createWriteStream(tmp)));
  }

  /** The browser's upload, streamed to disk with a hard size cap. Returns the bytes written. */
  async writeStream(p: string, body: ReadableStream<Uint8Array>, maxBytes: number): Promise<number> {
    return writeThroughTemp(p, ".part", async (tmp) => {
      let total = 0;
      const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          total += chunk.byteLength;
          if (total > maxBytes) controller.error(new Error("too large"));
          else controller.enqueue(chunk);
        },
      });
      await pipeline(Readable.fromWeb(body.pipeThrough(counter) as never), createWriteStream(tmp));
      return total;
    });
  }

  async delete(paths: string[]) {
    for (const p of paths) {
      if (p.endsWith("/")) rmSync(diskDir(p), { recursive: true, force: true });
      else
        await unlink(diskFile(p)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
    }
  }

  async list(prefix: string) {
    const dir = diskDir(prefix);
    if (!existsSync(/* turbopackIgnore: true */ dir)) return [];
    const root = diskRoot();
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else out.push(path.relative(root, full).split(path.sep).join("/"));
      }
    };
    walk(dir);
    return out;
  }
}
