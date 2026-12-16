// Which recording store is configured. Kept free of Node imports so the proxy (the CSP) can read it too.

export type StoreKind = "blob" | "disk";

const has = (name: string) => Boolean(process.env[name]?.trim());
const blobConfigured = () => has("BLOB_READ_WRITE_TOKEN") || (has("BLOB_STORE_ID") && (has("VERCEL_OIDC_TOKEN") || has("VERCEL")));

/**
 * The configured store. RECORDING_STORE picks one explicitly ("blob" or "disk"). Otherwise Blob when it is connected,
 * and disk only outside production: on a serverless host a local disk would lose the files.
 */
export function storeKind(): StoreKind | null {
  const chosen = process.env.RECORDING_STORE?.trim().toLowerCase();
  if (chosen === "blob") return blobConfigured() ? "blob" : null;
  if (chosen === "disk") return "disk";
  if (blobConfigured()) return "blob";
  return process.env.NODE_ENV === "production" ? null : "disk";
}

/** Where the browser sends a Blob upload (the SDK's own default, or its override). Only allowed by the CSP when Blob is the store. */
export const blobUploadOrigin = () => {
  const url = (process.env.NEXT_PUBLIC_VERCEL_BLOB_API_URL ?? process.env.VERCEL_BLOB_API_URL ?? "https://vercel.com/api/blob").trim();
  try {
    return new URL(url).origin;
  } catch {
    return "https://vercel.com";
  }
};
