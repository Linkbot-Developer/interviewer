import { randomBytes } from "node:crypto";

/** Short random id for rows that are never used as a secret. */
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
