// Which recording store is configured. Kept free of Node imports so the proxy (the CSP) can read it too.

export type StoreKind = "r2" | "disk";

const env = (name: string) => process.env[name]?.trim() || "";
/** Cloudflare R2, through its S3 API: the endpoint (account or jurisdiction), the bucket and an access key pair. */
export const r2Config = () => {
  const endpoint = env("R2_ENDPOINT").replace(/\/+$/, "");
  const bucket = env("R2_BUCKET");
  const accessKeyId = env("R2_ACCESS_KEY_ID");
  const secretAccessKey = env("R2_SECRET_ACCESS_KEY");
  return endpoint && bucket && accessKeyId && secretAccessKey ? { endpoint, bucket, accessKeyId, secretAccessKey } : null;
};

/**
 * The configured store. RECORDING_STORE picks one explicitly ("r2" or "disk"). Otherwise R2 when it is configured,
 * and disk only outside production: on a serverless host a local disk would lose the files.
 */
export function storeKind(): StoreKind | null {
  const chosen = env("RECORDING_STORE").toLowerCase();
  if (chosen === "r2") return r2Config() ? "r2" : null;
  if (chosen === "disk") return "disk";
  if (r2Config()) return "r2";
  return process.env.NODE_ENV === "production" ? null : "disk";
}

/** Where the candidate's browser sends an R2 upload. Only allowed by the CSP when R2 is the store. */
export const r2UploadOrigin = (): string | null => {
  const cfg = r2Config();
  if (!cfg) return null;
  try {
    return new URL(cfg.endpoint).origin;
  } catch {
    return null;
  }
};
