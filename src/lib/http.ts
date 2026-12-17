import { clamp } from "./clamp";

export class PayloadTooLarge extends Error {}

/** Reads a request body, refusing anything longer than `maxBytes` without buffering it all first. */
export async function readBytes(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLarge();
  if (!request.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new PayloadTooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Parses a size-limited JSON body. Returns null for anything that is too large or not JSON. */
export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBytes(request, maxBytes)));
  } catch {
    return null;
  }
}

/**
 * The client address added by the nearest trusted proxy, or "direct". TRUSTED_PROXY_HOPS (0 to 5; default 1
 * on Vercel, else 0) is the number of proxies in front: 0 ignores X-Forwarded-For, 1 takes its last entry,
 * 2 the one before it, and so on.
 */
export function clientIp(headers: Headers): string {
  const raw = process.env.TRUSTED_PROXY_HOPS?.trim();
  const fallback = process.env.VERCEL === "1" ? 1 : 0;
  const hops = raw ? clamp(Math.floor(Number(raw)) || 0, 0, 5) : fallback;
  if (hops === 0) return "direct";
  const list = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list[list.length - hops] ?? "direct";
}
