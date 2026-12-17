import { eq } from "drizzle-orm";
import type { Db } from "./db";
import { settings } from "./db/schema";

type Settings = typeof settings.$inferSelect;

/** The settings row, or only the named columns of it. Name columns to avoid reading the logo data URL. */
export async function loadSettings(db: Db): Promise<Settings | undefined>;
export async function loadSettings<K extends keyof Settings>(db: Db, ...columns: K[]): Promise<Pick<Settings, K> | undefined>;
export async function loadSettings(db: Db, ...columns: (keyof Settings)[]) {
  const where = eq(settings.id, 1);
  if (columns.length === 0) return (await db.select().from(settings).where(where))[0];
  return (await db.select(Object.fromEntries(columns.map((c) => [c, settings[c]]))).from(settings).where(where))[0];
}

export async function loadRetentionDays(db: Db): Promise<number> {
  return (await loadSettings(db, "retentionDays"))?.retentionDays ?? 30;
}
