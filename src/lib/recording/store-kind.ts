import { envValue } from "@/lib/env";

export type StoreKind = "r2" | "disk";

/** The Cloudflare R2 settings, or null when any is missing. */
export const r2Config = () => {
  const endpoint = envValue("R2_ENDPOINT").replace(/\/+$/, "");
  const bucket = envValue("R2_BUCKET");
  const accessKeyId = envValue("R2_ACCESS_KEY_ID");
  const secretAccessKey = envValue("R2_SECRET_ACCESS_KEY");
  return endpoint && bucket && accessKeyId && secretAccessKey ? { endpoint, bucket, accessKeyId, secretAccessKey } : null;
};

/** The configured store: RECORDING_STORE when set, else R2 when configured, else disk outside production. */
export function storeKind(): StoreKind | null {
  const chosen = envValue("RECORDING_STORE").toLowerCase();
  if (chosen === "r2") return r2Config() ? "r2" : null;
  if (chosen === "disk") return "disk";
  if (r2Config()) return "r2";
  return process.env.NODE_ENV === "production" ? null : "disk";
}

export const r2UploadOrigin = (): string | null => {
  const cfg = r2Config();
  if (!cfg) return null;
  try {
    return new URL(cfg.endpoint).origin;
  } catch {
    return null;
  }
};
