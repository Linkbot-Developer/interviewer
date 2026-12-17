import { randomBytes } from "node:crypto";

export const newId = () => randomBytes(9).toString("base64url");

export function slugify(input: string, fallback = "item"): string {
  const s = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36);
  return s || fallback;
}
