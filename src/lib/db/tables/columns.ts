import { integer } from "drizzle-orm/sqlite-core";

export const timestampMs = (name: string) => integer(name, { mode: "timestamp_ms" });
