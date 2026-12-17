// The R2 recording store: a private Cloudflare R2 bucket, through its S3 API.

import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { AwsClient } from "aws4fetch";
import type { ReadResult, RecordingStore } from "./store";
import { r2Config } from "./store-kind";
import { assertPath } from "./store-paths";

const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export class R2Store implements RecordingStore {
  readonly kind = "r2" as const;
  private cfg = r2Config()!;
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

  async write(p: string, file: string, contentType: string) {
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
      for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) out.push(xmlText(m[1]!));
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") || undefined : undefined;
    } while (token);
    return out;
  }
}
