// Where recording files live. Two drivers behind one interface:
//   r2:   a private Cloudflare R2 bucket, through its S3 API. The candidate's browser uploads straight to it with a link
//         this server signs for one path, one content type and one exact size, for ten minutes, so a piece never passes
//         through a Function (request bodies are capped at 4.5 MB there). Reads are streamed through our own authenticated
//         route with the Range header passed on; no public or presigned read link is ever handed out.
//   disk: files under data/recordings (Docker with a volume, and development). The browser uploads to our own route.
// Paths are always of the form rec/<candidateId>/... and are built by this server, never taken from a client.

import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { AwsClient } from "aws4fetch";
import { r2Config, storeKind, type StoreKind } from "./store-kind";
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

/** Part of the whole file's name. Bump it when the way the file is made changes: every recording then gets a new one. */
export const WHOLE_FORMAT = 1;

/**
 * The whole interview as one MP4 (lib/recording/whole.ts), named by the set of ready pieces it holds. A file under the
 * current name is therefore complete and current: the store writes a file whole or not at all, so the name is the only
 * record needed. A piece that becomes ready later gives a new name, and the old file is deleted.
 */
export function wholeFilePath(candidateId: string, readyPieceIds: string[]): string {
  const digest = createHash("sha256").update(`v${WHOLE_FORMAT}:${[...readyPieceIds].sort().join(",")}`).digest("hex").slice(0, 16);
  return assertPath(`rec/${candidateId}/interview-${digest}.mp4`);
}
export const isWholeFilePath = (p: string) => /^rec\/[A-Za-z0-9_-]+\/interview-[0-9a-f]{16}\.mp4$/.test(p);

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
    // Write beside the target and rename, so a reader never sees half a file. Each writer has its own: two processes may
    // store the same file at once (the whole-interview MP4).
    const tmp = `${target}.${randomBytes(6).toString("hex")}.part`;
    try {
      await pipeline(createReadStream(file), createWriteStream(tmp));
      await rename(tmp, target);
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw error;
    }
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

// ---------- r2 ----------

const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/**
 * R2 keeps no per-file expiry: the bucket's lifecycle rule (430 days under rec/, longer than any retention can be) is the
 * last resort, and erasure deletes the files. `ttlDays` is therefore not used here.
 */
class R2Store implements RecordingStore {
  readonly kind = "r2" as const;
  private cfg = r2Config()!;
  // Three quick retries of a 5xx (about a third of a second), not aws4fetch's default ten (close to a minute): this runs
  // inside requests, and the deletion queue and maintenance retry on their own.
  private aws = new AwsClient({ accessKeyId: this.cfg.accessKeyId, secretAccessKey: this.cfg.secretAccessKey, service: "s3", region: "auto", retries: 3 });

  private url(p: string, query = "") {
    return `${this.cfg.endpoint}/${this.cfg.bucket}/${p}${query}`;
  }

  private async ok(res: Response, what: string, allowed: number[] = []) {
    if (res.ok || allowed.includes(res.status)) return res;
    await res.body?.cancel().catch(() => {});
    throw new Error(`recording store: ${what} ${res.status}`);
  }

  async head(p: string) {
    const res = await this.ok(await this.aws.fetch(this.url(assertPath(p)), { method: "HEAD" }), "head", [404]);
    if (res.status === 404) return null;
    return { size: Number(res.headers.get("content-length") ?? 0), contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  }

  async read(p: string, range?: string | null): Promise<ReadResult | null> {
    const res = await this.ok(await this.aws.fetch(this.url(assertPath(p)), range ? { headers: { range } } : {}), "read", [404, 416]);
    if (res.status === 404 || res.status === 416 || !res.body) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const length = res.headers.get("content-length");
    return {
      body: res.body,
      status: res.status === 206 ? 206 : 200,
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
      contentLength: length ? Number(length) : null,
      contentRange: res.headers.get("content-range"),
    };
  }

  async download(p: string, dest: string) {
    const r = await this.read(p);
    if (!r) throw new Error("recording store: not found");
    await pipeline(Readable.fromWeb(r.body as never), createWriteStream(dest));
  }

  async write(p: string, file: string, contentType: string, _ttlDays: number) {
    // Signed first, then sent with the bytes themselves: handed a Request, the server's fetch sends the body as a stream
    // with no length, which R2 refuses (411).
    const body = await readFile(file);
    const signed = await this.aws.sign(this.url(assertPath(p)), { method: "PUT", headers: { "content-type": contentType }, body });
    await this.ok(await fetch(signed.url, { method: "PUT", headers: signed.headers, body }), "write");
  }

  /** A link the browser can PUT one piece to: this path, this content type and exactly this many bytes, until it expires. */
  async presignUpload(p: string, contentType: string, size: number, expiresSeconds: number): Promise<string> {
    const req = new Request(this.url(assertPath(p), `?X-Amz-Expires=${Math.round(expiresSeconds)}`), { method: "PUT", headers: { "content-type": contentType, "content-length": String(size) } });
    const signed = await this.aws.sign(req, { aws: { signQuery: true, allHeaders: true } });
    return signed.url;
  }

  async delete(paths: string[]) {
    const files: string[] = [];
    for (const p of paths) {
      if (p.endsWith("/")) files.push(...(await this.list(p)));
      else files.push(assertPath(p));
    }
    // Ten at a time; a file that is already gone counts as deleted.
    for (let i = 0; i < files.length; i += 10) {
      await Promise.all(files.slice(i, i + 10).map(async (f) => this.ok(await this.aws.fetch(this.url(f), { method: "DELETE" }), "delete", [404])));
    }
  }

  async list(prefix: string) {
    const out: string[] = [];
    let token: string | undefined;
    do {
      const q = `?list-type=2&max-keys=1000&prefix=${encodeURIComponent(assertPath(prefix))}${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
      const xml = await (await this.ok(await this.aws.fetch(this.url("", q)), "list")).text();
      out.push(...[...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => xmlText(m[1]!)));
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") || undefined : undefined;
    } while (token);
    return out;
  }
}

// ---------- selection ----------

const holder = globalThis as unknown as { __recordingStore?: { kind: StoreKind; store: RecordingStore } };

export function getStore(): RecordingStore | null {
  const kind = storeKind();
  if (!kind) return null;
  if (holder.__recordingStore?.kind !== kind) holder.__recordingStore = { kind, store: kind === "r2" ? new R2Store() : new DiskStore() };
  return holder.__recordingStore.store;
}

/** The R2 driver, for the upload route that signs a browser upload. By kind, for the same reason as diskStore below. */
export const r2Store = (s: RecordingStore | null): R2Store | null => (s?.kind === "r2" ? (s as R2Store) : null);

/** The disk driver, for the upload route that streams a browser upload to it. */
// By kind, not instanceof: the store is cached on globalThis, and each route bundle of a production build has its own copy
// of these classes, so the instance one route made is not an instance of another route's DiskStore.
export const diskStore = (s: RecordingStore | null): DiskStore | null => (s?.kind === "disk" ? (s as DiskStore) : null);
