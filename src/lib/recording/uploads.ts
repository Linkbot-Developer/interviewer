// The candidate's finished pieces: kept in IndexedDB and uploaded to the server one at a time, with retries.

import { postJson } from "@/lib/post-json";
import { sleep } from "@/lib/sleep";
import type { SentenceAuth } from "@/lib/voice/speaker";
import { MAX_UNMIXED, baseType } from "./config";
import { setStatus } from "./recorder-status";

export type Unmixed = SentenceAuth & { text: string; offsetMs: number };
export type PieceMeta = { pieceId: string; upload: "r2" | "disk"; path: string };
type Finished = PieceMeta & { mime: string; blob: Blob; unmixed: Unmixed[]; endedAt: number; tries: number };

const DB_NAME = "interview-recording";
const MAX_TRIES = 12;
const LINK_REFUSED = [400, 401, 403, 404];
const DISK_UPLOAD_REFUSED = [403, 410, 413, 415];
const COMPLETE_REFUSED = [400, 401, 403, 404, 410];

const openDb = () =>
  new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("pieces", { keyPath: "pieceId" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = run(db.transaction("pieces", mode).objectStore("pieces"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close();
    }
  });
}

const saveLocal = (p: Finished) => idb("readwrite", (s) => s.put(p));
const dropLocal = (id: string) => idb("readwrite", (s) => s.delete(id));
const loadLocal = async () => (await idb<Finished[]>("readonly", (s) => s.getAll() as IDBRequest<Finished[]>)) ?? [];

/** Registers the next piece with the server, which says where to upload it. Null when refused or unreachable. */
export const register = (mime: string, hasVideo: boolean): Promise<PieceMeta | null> =>
  postJson("/api/interview/recording/piece", { mime, hasVideo })
    .then((r) => (r.ok ? (r.json() as Promise<PieceMeta>) : null))
    .catch(() => null);

/** One upload attempt: the file, then the completion. Throws to be retried; false when the server refuses for good. */
async function send(p: Finished): Promise<boolean> {
  if (p.upload === "r2") {
    const ask = await postJson("/api/interview/recording/upload", { pieceId: p.pieceId, size: p.blob.size });
    if (LINK_REFUSED.includes(ask.status)) return false;
    if (!ask.ok) throw new Error(`upload link ${ask.status}`);
    const { url, contentType } = (await ask.json()) as { url: string; contentType: string };
    const put = await fetch(url, { method: "PUT", headers: { "Content-Type": contentType }, body: p.blob });
    if (!put.ok) throw new Error(`upload ${put.status}`);
  } else {
    const res = await fetch(`/api/interview/recording/upload?piece=${encodeURIComponent(p.pieceId)}`, { method: "PUT", headers: { "Content-Type": baseType(p.mime) }, body: p.blob });
    if (DISK_UPLOAD_REFUSED.includes(res.status)) return false;
    if (!res.ok) throw new Error(`upload ${res.status}`);
  }
  const done = await postJson("/api/interview/recording/complete", {
    pieceId: p.pieceId,
    endedAgoMs: Math.max(0, Math.round(Date.now() - p.endedAt)),
    unmixed: p.unmixed.slice(0, MAX_UNMIXED).map(({ seq, n, sig, text, offsetMs }) => ({ seq, n, sig, text, offsetMs: Math.round(offsetMs) })),
  });
  if (done.ok) return true;
  if (COMPLETE_REFUSED.includes(done.status)) return false;
  throw new Error(`complete ${done.status}`);
}

const queue: Finished[] = [];
let running: Promise<void> | null = null;
let undelivered = 0;

function pump() {
  if (running) return running;
  running = (async () => {
    while (queue.length) {
      const p = queue[0]!;
      try {
        if (!(await send(p))) undelivered += 1;
        queue.shift();
        await dropLocal(p.pieceId);
      } catch {
        p.tries += 1;
        if (p.tries >= MAX_TRIES) {
          queue.shift();
          undelivered += 1;
        } else await sleep(Math.min(30_000, 1_000 * 2 ** p.tries));
      }
      setStatus({ pending: queue.length });
    }
    running = null;
  })();
  return running;
}

export function enqueue(p: Finished) {
  queue.push(p);
  setStatus({ pending: queue.length });
  void saveLocal(p);
  void pump();
}

/** Queues the pieces an earlier page finished but never delivered. */
export async function resumeUploads() {
  const left = await loadLocal();
  for (const p of left) if (!queue.some((q) => q.pieceId === p.pieceId)) queue.push({ ...p, tries: 0 });
  if (queue.length) {
    setStatus({ pending: queue.length });
    void pump();
  }
}

export function countUndelivered() {
  undelivered += 1;
}

/** Waits for the queue to empty, at most `timeoutMs`. True when every piece reached the server. */
export async function settleUploads(timeoutMs: number): Promise<boolean> {
  const drained = (async () => {
    while (queue.length || running) await (running ?? sleep(50));
  })();
  await Promise.race([drained, sleep(timeoutMs)]);
  return queue.length === 0 && undelivered === 0;
}
