// Where recording files live: a private R2 bucket (store-r2.ts) or files on local disk (store-disk.ts), behind one interface.

import { DiskStore } from "./store-disk";
import { storeKind, type StoreKind } from "./store-kind";
import { R2Store } from "./store-r2";

export type ReadResult = {
  body: ReadableStream<Uint8Array>;
  status: 200 | 206;
  contentType: string;
  contentLength: number | null;
  contentRange: string | null;
};

/** A stored file as a private, range-aware HTTP response. */
export function storedFileResponse(file: ReadResult, headers: Record<string, string>): Response {
  const all = new Headers({ ...headers, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  if (file.contentLength != null) all.set("Content-Length", String(file.contentLength));
  if (file.contentRange) all.set("Content-Range", file.contentRange);
  return new Response(file.body, { status: file.status, headers: all });
}

export interface RecordingStore {
  readonly kind: StoreKind;
  head(p: string): Promise<{ size: number; contentType: string } | null>;
  read(p: string, range?: string | null): Promise<ReadResult | null>;
  /** Copies a stored file to a local file. */
  download(p: string, dest: string): Promise<void>;
  /** Stores a local file. Overwrites. */
  write(p: string, file: string, contentType: string): Promise<void>;
  delete(paths: string[]): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

const holder = globalThis as unknown as { __recordingStore?: { kind: StoreKind; store: RecordingStore } };

export function getStore(): RecordingStore | null {
  const kind = storeKind();
  if (!kind) return null;
  if (holder.__recordingStore?.kind !== kind) holder.__recordingStore = { kind, store: kind === "r2" ? new R2Store() : new DiskStore() };
  return holder.__recordingStore.store;
}

export const r2Store = (s: RecordingStore | null): R2Store | null => (s?.kind === "r2" ? (s as R2Store) : null);

export const diskStore = (s: RecordingStore | null): DiskStore | null => (s?.kind === "disk" ? (s as DiskStore) : null);
