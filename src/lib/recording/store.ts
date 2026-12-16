// Where recording files live. Two drivers behind one interface:
//   blob: private Vercel Blob. The candidate's browser uploads straight to it with a token this server signs, so a piece
//         never passes through a Function (request bodies are capped at 4.5 MB there). Reads are streamed through our own
//         authenticated route with the Range header passed on; no public or presigned link is ever handed out.
//   disk: files under data/recordings (Docker with a volume, and development). The browser uploads to our own route.
// Paths are always of the form rec/<candidateId>/... and are built by this server, never taken from a client.

import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { storeKind, type StoreKind } from "./store-kind";
export { storeKind, type StoreKind };

export type ReadResult = {
  body: ReadableStream<Uint8Array>;
  status: 200 | 206;
  contentType: string;
  contentLength: number | null;
  contentRange: string | null;
};

export interface RecordingStore {
  readonly kind: StoreKind;
  head(p: string): Promise<{ size: number; contentType: string } | null>;
  read(p: string, range?: string | null): Promise<ReadResult | null>;
  /** Copies a stored file to a local file (for processing). */
  download(p: string, dest: string): Promise<void>;
  /** Stores a local file. Overwrites. */
  write(p: string, file: string, contentType: string, ttlDays: number): Promise<void>;
  delete(paths: string[]): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

const SAFE_PATH = /^rec\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\/?([A-Za-z0-9_-]+\.[a-z0-9]+)?$/;
/** Throws on anything that is not a path this module builds: no "..", no absolute paths, no other prefix. */
export function assertPath(p: string): string {
  if (!SAFE_PATH.test(p) || p.includes("..")) throw new Error("recording store: refused path");
  return p;
}

export const pieceRawPath = (candidateId: string, pieceId: string, ext: string) => assertPath(`rec/${candidateId}/raw/${pieceId}.${ext}`);
export const pieceFilePath = (candidateId: string, pieceId: string) => assertPath(`rec/${candidateId}/${pieceId}.m4s`);
export const candidatePrefix = (candidateId: string) => assertPath(`rec/${candidateId}/`);

// ---------- disk ----------

// The disk store reads paths only known at run time. Without the turbopackIgnore comments on these calls the build traces
// the whole project (and the ffmpeg binary) into every server function that imports this file: 10 MB became 42 MB.
const diskRoot = () => path.resolve(/* turbopackIgnore: true */ process.env.RECORDING_DIR?.trim() || "data/recordings");

function diskFile(p: string): string {
  const root = diskRoot();
  const full = path.resolve(root, assertPath(p));
  if (!full.startsWith(root + path.sep)) throw new Error("recording store: refused path");
  return full;
}

/** A prefix ("rec/<id>/") as a directory under the root. */
function diskDir(prefix: string): string {
  const root = diskRoot();
  const full = path.resolve(root, assertPath(prefix));
  if (!full.startsWith(root + path.sep) || !prefix.endsWith("/")) throw new Error("recording store: refused path");
  return full;
}

/** Parses "bytes=a-b" (one range). Null when absent or not satisfiable. */
export function parseRange(range: string | null | undefined, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? "");
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end };
}

const TYPES: Record<string, string> = { mp4: "video/mp4", m4s: "video/mp4", webm: "video/webm" };

class DiskStore implements RecordingStore {
  readonly kind = "disk" as const;

  async head(p: string) {
    try {
      const s = await stat(/* turbopackIgnore: true */ diskFile(p));
      return { size: s.size, contentType: TYPES[p.split(".").pop() ?? ""] ?? "application/octet-stream" };
    } catch {
      return null;
    }
  }

  async read(p: string, range?: string | null): Promise<ReadResult | null> {
    const file = diskFile(p);
    if (!existsSync(/* turbopackIgnore: true */ file)) return null;
    const size = statSync(/* turbopackIgnore: true */ file).size;
    const r = parseRange(range, size);
    const stream = r ? createReadStream(/* turbopackIgnore: true */ file, { start: r.start, end: r.end }) : createReadStream(/* turbopackIgnore: true */ file);
    return {
      body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
      status: r ? 206 : 200,
      contentType: TYPES[p.split(".").pop() ?? ""] ?? "application/octet-stream",
      contentLength: r ? r.end - r.start + 1 : size,
      contentRange: r ? `bytes ${r.start}-${r.end}/${size}` : null,
    };
  }

  async download(p: string, dest: string) {
    await pipeline(createReadStream(/* turbopackIgnore: true */ diskFile(p)), createWriteStream(dest));
  }

  async write(p: string, file: string, _contentType: string, _ttlDays: number) {
    const target = diskFile(p);
    mkdirSync(path.dirname(target), { recursive: true });
    // Write beside the target and rename, so a reader never sees half a file.
    const tmp = `${target}.part`;
    await pipeline(createReadStream(file), createWriteStream(tmp));
    await rename(tmp, target);
  }

  /** The browser's upload, streamed to disk with a hard size cap. */
  async writeStream(p: string, body: ReadableStream<Uint8Array>, maxBytes: number): Promise<number> {
    const target = diskFile(p);
    mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.part`;
    let total = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) controller.error(new Error("too large"));
        else controller.enqueue(chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(body.pipeThrough(counter) as never), createWriteStream(tmp));
      await rename(tmp, target);
      return total;
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw error;
    }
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
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else out.push(path.relative(diskRoot(), full).split(path.sep).join("/"));
      }
    };
    walk(dir);
    return out;
  }
}

// ---------- blob ----------

class BlobStore implements RecordingStore {
  readonly kind = "blob" as const;
  private sdk = import("@vercel/blob");

  async head(p: string) {
    const { head, BlobNotFoundError } = await this.sdk;
    try {
      const h = await head(assertPath(p));
      return { size: h.size, contentType: h.contentType };
    } catch (error) {
      if (error instanceof BlobNotFoundError) return null;
      throw error;
    }
  }

  async read(p: string, range?: string | null): Promise<ReadResult | null> {
    const { get } = await this.sdk;
    // A Range header is passed on; the store answers 206, which the SDK returns as a normal result with the raw headers.
    const result = await get(assertPath(p), { access: "private", ...(range ? { headers: { range } } : {}) });
    if (!result || result.statusCode !== 200) return null;
    const contentRange = result.headers.get("content-range");
    const length = result.headers.get("content-length");
    return {
      body: result.stream,
      status: contentRange ? 206 : 200,
      contentType: result.blob.contentType,
      contentLength: length ? Number(length) : null,
      contentRange,
    };
  }

  async download(p: string, dest: string) {
    const r = await this.read(p);
    if (!r) throw new Error("recording store: not found");
    await pipeline(Readable.fromWeb(r.body as never), createWriteStream(dest));
  }

  async write(p: string, file: string, contentType: string, ttlDays: number) {
    const { put } = await this.sdk;
    await put(assertPath(p), await readFile(file), {
      access: "private",
      contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
      ttlDays: Math.min(730, Math.max(1, Math.ceil(ttlDays))),
    });
  }

  async delete(paths: string[]) {
    const { del } = await this.sdk;
    const files: string[] = [];
    for (const p of paths) {
      if (p.endsWith("/")) files.push(...(await this.list(p)));
      else files.push(assertPath(p));
    }
    for (let i = 0; i < files.length; i += 100) if (files.slice(i, i + 100).length) await del(files.slice(i, i + 100));
  }

  async list(prefix: string) {
    const { list } = await this.sdk;
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: assertPath(prefix), cursor, limit: 1000 });
      out.push(...page.blobs.map((b) => b.pathname));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  }
}

// ---------- selection ----------

const holder = globalThis as unknown as { __recordingStore?: { kind: StoreKind; store: RecordingStore } };

export function getStore(): RecordingStore | null {
  const kind = storeKind();
  if (!kind) return null;
  if (holder.__recordingStore?.kind !== kind) holder.__recordingStore = { kind, store: kind === "blob" ? new BlobStore() : new DiskStore() };
  return holder.__recordingStore.store;
}

/** The disk driver, for the upload route that streams a browser upload to it. */
// By kind, not instanceof: the store is cached on globalThis, and each route bundle of a production build has its own copy
// of these classes, so the instance one route made is not an instance of another route's DiskStore.
export const diskStore = (s: RecordingStore | null): DiskStore | null => (s?.kind === "disk" ? (s as DiskStore) : null);
