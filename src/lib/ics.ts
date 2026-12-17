// One interview as a calendar event: an RFC 5545 file that Apple Calendar, Outlook and Google Calendar import, and a
// Google Calendar "add event" link. Times are written as UTC instants, so each calendar shows them in its owner's zone.

export type InterviewEvent = {
  /** The same for every version of this interview's event, so a new file replaces the old event. */
  uid: string;
  /** Rises with each new version of the event (a new link), so calendars take the newer one. */
  sequence: number;
  start: Date;
  end: Date;
  title: string;
  description: string;
  /** The candidate's private link. */
  url: string;
};

const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** TEXT value escaping (RFC 5545 3.3.11). */
const text = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds a content line to 75 octets (RFC 5545 3.1), never inside a UTF-8 character. */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > 75) {
      out.push(cur);
      cur = " ";
      bytes = 1;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n");
}

/** A calendar of events. `name` titles a subscribed feed in the calendar app. */
export function icsCalendar(events: InterviewEvent[], o: { now?: Date; name?: string } = {}): string {
  const now = o.now ?? new Date();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Linkbot//Interviewer//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...(o.name ? [`X-WR-CALNAME:${text(o.name)}`] : []),
    ...events.flatMap((e) => [
      "BEGIN:VEVENT",
      `UID:${e.uid}`,
      `SEQUENCE:${e.sequence}`,
      `DTSTAMP:${utc(now)}`,
      `DTSTART:${utc(e.start)}`,
      `DTEND:${utc(e.end)}`,
      `SUMMARY:${text(e.title)}`,
      `DESCRIPTION:${text(e.description)}`,
      `URL:${e.url}`,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

export const icsFile = (e: InterviewEvent, now = new Date()) => icsCalendar([e], { now });

export function googleCalendarUrl(e: InterviewEvent): string {
  const q = new URLSearchParams({ action: "TEMPLATE", text: e.title, dates: `${utc(e.start)}/${utc(e.end)}`, details: e.description });
  return `https://calendar.google.com/calendar/render?${q}`;
}
