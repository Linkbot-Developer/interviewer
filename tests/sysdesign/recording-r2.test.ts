// Interview recording on Cloudflare R2 (S3 API), against a fake endpoint: what the driver asks of R2 and how it reads the
// answers. The live bucket was checked by hand (a signed upload of the wrong size or type is refused with 403).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.RECORDING_STORE = "r2";
process.env.R2_ENDPOINT = "https://acct.r2.example.com/";
process.env.R2_BUCKET = "recs";
process.env.R2_ACCESS_KEY_ID = "AKIDEXAMPLE";
process.env.R2_SECRET_ACCESS_KEY = "secret-example-secret-example";

import { recordingNoticeSuffix, recordingProcessor } from "@/lib/recording/availability";
import { getStore, r2Store } from "@/lib/recording/store";
import { r2UploadOrigin, storeKind } from "@/lib/recording/store-kind";

type Call = { method: string; url: URL; headers: Headers };
const calls: Call[] = [];
let respond: (c: Call) => Response = () => new Response(null, { status: 200 });
const real = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const c = { method: req.method, url: new URL(req.url), headers: req.headers };
    calls.push(c);
    return respond(c);
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = real;
});

describe("R2 as the recording store", () => {
  it("is chosen when configured, and names Cloudflare in the notice and the CSP", () => {
    expect(storeKind()).toBe("r2");
    expect(getStore()!.kind).toBe("r2");
    expect(recordingNoticeSuffix()).toBe("#rec.1.r2");
    expect(recordingProcessor()!.name).toMatch(/^Cloudflare R2/);
    expect(r2UploadOrigin()).toBe("https://acct.r2.example.com");
  });

  it("an upload link is signed for one path, its type and its exact size, and expires", async () => {
    const url = new URL(await r2Store(getStore())!.presignUpload("rec/c1/raw/p1.mp4", "video/mp4", 12345, 600));
    expect(url.origin + url.pathname).toBe("https://acct.r2.example.com/recs/rec/c1/raw/p1.mp4");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(url.searchParams.get("X-Amz-SignedHeaders")!.split(";")).toEqual(expect.arrayContaining(["content-length", "content-type", "host"]));
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("X-Amz-Credential")).toMatch(/^AKIDEXAMPLE\/\d{8}\/auto\/s3\/aws4_request$/);
    await expect(r2Store(getStore())!.presignUpload("../etc/passwd", "video/mp4", 1, 600)).rejects.toThrow(/refused path/);
  });

  it("reads a byte range through the store, and a missing file is null", async () => {
    respond = (c) => (c.url.pathname.endsWith("/gone.m4s") ? new Response("<Error/>", { status: 404 }) : new Response("0123456789", { status: 206, headers: { "content-range": "bytes 0-9/100", "content-length": "10", "content-type": "video/mp4" } }));
    const r = await getStore()!.read("rec/c1/p1.m4s", "bytes=0-9");
    expect(r!.status).toBe(206);
    expect(r!.contentRange).toBe("bytes 0-9/100");
    expect(await new Response(r!.body).text()).toBe("0123456789");
    expect(calls.at(-1)!.headers.get("range")).toBe("bytes=0-9");
    expect(calls.at(-1)!.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);
    expect(await getStore()!.read("rec/c1/gone.m4s")).toBeNull();
    expect(await getStore()!.head("rec/c1/gone.m4s")).toBeNull();
  });

  it("lists a folder across pages, and deletes every file in it; a file already gone is fine", async () => {
    calls.length = 0;
    respond = (c) => {
      if (c.method === "GET" && c.url.searchParams.get("list-type") === "2") {
        const more = !c.url.searchParams.get("continuation-token");
        return new Response(
          more
            ? "<ListBucketResult><Key>rec/c1/a.m4s</Key><Key>rec/c1/raw/b.mp4</Key><IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;2</NextContinuationToken></ListBucketResult>"
            : "<ListBucketResult><Key>rec/c1/c.m4s</Key><IsTruncated>false</IsTruncated></ListBucketResult>",
        );
      }
      if (c.method === "DELETE") return new Response(null, { status: c.url.pathname.endsWith("c.m4s") ? 404 : 204 });
      return new Response(null, { status: 500 });
    };
    expect(await getStore()!.list("rec/c1/")).toEqual(["rec/c1/a.m4s", "rec/c1/raw/b.mp4", "rec/c1/c.m4s"]);
    expect(calls[1]!.url.searchParams.get("continuation-token")).toBe("t&2");
    calls.length = 0;
    await getStore()!.delete(["rec/c1/"]);
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url.pathname).sort()).toEqual(["/recs/rec/c1/a.m4s", "/recs/rec/c1/c.m4s", "/recs/rec/c1/raw/b.mp4"]);
  });

  it("a store error is thrown, so the deletion queue retries it", async () => {
    respond = () => new Response("<Error/>", { status: 503 });
    await expect(getStore()!.delete(["rec/c1/x.m4s"])).rejects.toThrow(/delete 503/);
  });
});
