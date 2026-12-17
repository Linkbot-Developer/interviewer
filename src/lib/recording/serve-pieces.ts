// A loopback HTTP server that streams stored recording pieces to ffmpeg.

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { RecordingStore } from "./store";

export type ServedPieces = { url: (i: number) => string; close: () => Promise<void> };

/** Serves the pieces on 127.0.0.1 behind a random path, passing Range requests on to the store. */
export async function servePieces(store: RecordingStore, pieces: { path: string }[]): Promise<ServedPieces> {
  const token = randomBytes(12).toString("hex");
  const server = createServer((req, res) => {
    const m = /^\/([0-9a-f]+)\/(\d+)\.mp4$/.exec(req.url ?? "");
    const piece = m && m[1] === token ? pieces[Number(m[2])] : undefined;
    if (!piece || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(404).end();
      return;
    }
    store.read(piece.path, req.headers.range ?? null).then(
      (file) => {
        if (!file) return void res.writeHead(404).end();
        const headers: Record<string, string> = { "content-type": "video/mp4", "accept-ranges": "bytes" };
        if (file.contentLength != null) headers["content-length"] = String(file.contentLength);
        if (file.contentRange) headers["content-range"] = file.contentRange;
        res.writeHead(file.status, headers);
        if (req.method === "HEAD") return void file.body.cancel().then(() => res.end(), () => res.end());
        const body = Readable.fromWeb(file.body as never);
        res.on("close", () => body.destroy());
        body.on("error", () => res.destroy());
        body.pipe(res);
      },
      () => res.writeHead(502).end(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: (i) => `http://127.0.0.1:${port}/${token}/${i}.mp4`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
