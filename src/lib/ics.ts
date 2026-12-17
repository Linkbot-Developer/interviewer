// Interviews as calendar events: an RFC 5545 file for any calendar app, and a Google Calendar "add event" link.

export type InterviewEvent = {
  /** The same for every version of this interview's event. */
  uid: string;
  /** Rises with each new version of the event. */
  sequence: number;
  start: Date;
  end: Date;
  title: string;
  description: string;
  url: string;
};

const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

const escapeText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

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

/** A calendar of events, with times as UTC instants. `name` titles a subscribed feed in the calendar app. */
export function icsCalendar(events: InterviewEvent[], o: { now?: Date; name?: string } = {}): string {
  const stamp = utc(o.now ?? new Date());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Linkbot//Interviewer//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...(o.name ? [`X-WR-CALNAME:${escapeText(o.name)}`] : []),
    ...events.flatMap((e) => [
      "BEGIN:VEVENT",
      `UID:${e.uid}`,
      `SEQUENCE:${e.sequence}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${utc(e.start)}`,
      `DTEND:${utc(e.end)}`,
      `SUMMARY:${escapeText(e.title)}`,
      `DESCRIPTION:${escapeText(e.description)}`,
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
