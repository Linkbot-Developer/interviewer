// Wall-clock to UTC conversion for stage windows. Windows are stored as UTC milliseconds; a recruiter enters a local date
// and time in a named IANA zone. The conversion goes through Intl only (no dependency), refuses a time that does not exist
// (the hour skipped when clocks go forward), and takes the first occurrence of a time that happens twice (clocks go back).

export function isKnownTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64 || tz !== tz.trim()) return false;
  // Area/Location with capitalised segments (Intl itself would also accept "europe/berlin", "GMT+2" and abbreviations).
  if (tz !== "UTC" && !/^[A-Z][A-Za-z0-9_+\-]*(\/[A-Z][A-Za-z0-9_+\-]*)+$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatter = (tz: string) => {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(tz, f);
  }
  return f;
};

/** The wall clock of `ms` in `tz`, read back as if it were UTC. */
function wallAsUtc(ms: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = Number(part.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}

/** "YYYY-MM-DDTHH:mm" of an instant in a zone. */
export function utcMsToLocal(ms: number, tz: string): string {
  return new Date(wallAsUtc(ms, tz)).toISOString().slice(0, 16);
}

export type ZonedResult = { ok: true; ms: number } | { ok: false; reason: "invalid" | "nonexistent" };

/** Converts "YYYY-MM-DDTHH:mm" in `tz` to UTC ms. */
export function zonedLocalToUtc(local: string, tz: string): ZonedResult {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m || !isKnownTimeZone(tz)) return { ok: false, reason: "invalid" };
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(naive);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) return { ok: false, reason: "invalid" };
  // The offset on either side of the moment bounds every offset the zone can have there (a change never moves it by a day).
  const offsets = new Set([wallAsUtc(naive - 36 * 3_600_000, tz) - (naive - 36 * 3_600_000), wallAsUtc(naive + 36 * 3_600_000, tz) - (naive + 36 * 3_600_000), wallAsUtc(naive, tz) - naive]);
  const hits = [...offsets].map((o) => naive - o).filter((candidate) => wallAsUtc(candidate, tz) === naive);
  if (hits.length === 0) return { ok: false, reason: "nonexistent" };
  return { ok: true, ms: Math.min(...hits) };
}
