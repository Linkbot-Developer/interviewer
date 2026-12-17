/** Date and time strings for a stage link, in the candidate's zone and the agency's, with a fixed locale. */

const LOCALE = "en-GB";

function parts(ms: number, timeZone: string, options: Intl.DateTimeFormatOptions) {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat(LOCALE, { timeZone, hourCycle: "h23", ...options }).formatToParts(new Date(ms))) out[p.type] = p.value;
  return out;
}

/** "14:00" */
export function clock(ms: number, timeZone: string): string {
  const p = parts(ms, timeZone, { hour: "2-digit", minute: "2-digit" });
  return `${p.hour}:${p.minute}`;
}

/** "Friday 18 December" */
export function dayWords(ms: number, timeZone: string): string {
  const p = parts(ms, timeZone, { weekday: "long", day: "numeric", month: "long" });
  return `${p.weekday} ${p.day} ${p.month}`;
}

/** "Friday 18 December, 14:00" */
export function whenWords(ms: number, timeZone: string): string {
  return `${dayWords(ms, timeZone)}, ${clock(ms, timeZone)}`;
}

/** "Jakarta" from "Asia/Jakarta". */
export function zoneCity(timeZone: string): string {
  return (timeZone.split("/").pop() ?? timeZone).replace(/_/g, " ");
}

/** "GMT+7" or "CET" for that instant. */
function zoneAbbr(ms: number, timeZone: string): string {
  return parts(ms, timeZone, { timeZoneName: "short" }).timeZoneName ?? timeZone;
}

/** `timeZone` when the browser knows it, otherwise `fallback`. */
export function usableZone(timeZone: string | undefined, fallback: string): string {
  if (!timeZone) return fallback;
  try {
    new Intl.DateTimeFormat(LOCALE, { timeZone });
    return timeZone;
  } catch {
    return fallback;
  }
}

export type StageTimes = {
  /** "Friday 18 December, 14:00" in the candidate's zone. */
  when: string;
  /** "Your time (Jakarta, GMT+7)." */
  zoneLine: string;
  /** "In Singapore, where Harbour & Finch is based, that is 15:00 (GMT+8)." Only when the agency's wall time differs. */
  agencyLine: string | null;
  /** "Friday 18 December at 14:00, your time (Jakarta)" */
  inSentence: string;
  /** "13:50": when the link starts to work, only when the planned start is known too. */
  joinFrom: string | null;
};

/** All the time strings one stage page needs. `at` is the planned start when known, otherwise the instant the link opens. */
export function stageTimes(opts: { at: number; opensAt?: number; hasPlannedStart: boolean; candidateTz: string; agencyTz: string; agency: string }): StageTimes {
  const { at, opensAt, hasPlannedStart, candidateTz, agencyTz, agency } = opts;
  const myDay = dayWords(at, candidateTz);
  const myClock = clock(at, candidateTz);
  const theirDay = dayWords(at, agencyTz);
  const theirClock = clock(at, agencyTz);
  const mine = `${myDay}, ${myClock}`;
  const theirs = `${theirDay}, ${theirClock}`;
  const differs = candidateTz !== agencyTz && mine !== theirs;
  const agencyWhen = theirDay === myDay ? theirClock : theirs;
  return {
    when: mine,
    zoneLine: `Your time (${zoneCity(candidateTz)}, ${zoneAbbr(at, candidateTz)}).`,
    agencyLine: differs ? `In ${zoneCity(agencyTz)}, where ${agency} is based, that is ${agencyWhen} (${zoneAbbr(at, agencyTz)}).` : null,
    inSentence: `${myDay} at ${myClock}, your time (${zoneCity(candidateTz)})`,
    joinFrom: hasPlannedStart && opensAt !== undefined ? clock(opensAt, candidateTz) : null,
  };
}
