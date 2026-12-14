// Calendar delivery of an AI interview through the agency's own calendar system.
// The meeting link of the event IS the candidate's private /i/<token> link: the
// interview with Anna still happens on our page, with the AI notice and consent
// before she speaks. Nothing here joins, records or reads a meeting.

export type CalendarProvider = "lark" | "google" | "microsoft";

export interface ScheduleInput {
  /** Event title, e.g. "Interview: Senior Accountant". Contains no candidate data beyond what the invite needs. */
  title: string;
  /** Plain-text body; always contains joinUrl. */
  description: string;
  /** The candidate's private link (AI interview) or the meeting's join link. Treat as a secret: never log it. */
  joinUrl: string;
  /** Label for the join button where the provider shows one, e.g. "Join the AI interview" or "Join the meeting". */
  joinLabel?: string;
  start: Date;
  end: Date;
  /** IANA time zone the recruiter picked, e.g. "Asia/Singapore". */
  timeZone: string;
  candidate: { name: string; email: string };
  /** Mailbox or account of the recruiter who owns the event and is invited to it. */
  organizerEmail: string;
  /** Stable for one invite; providers that support it use it to make retries safe. */
  idempotencyKey: string;
}

/** What we store to update or cancel the event later. No link, no token. */
export interface ScheduledEvent {
  provider: CalendarProvider;
  eventId: string;
  /** Calendar or mailbox the event lives in, when the provider needs it to address the event. */
  calendarId: string;
}

export interface CalendarAdapter {
  provider: CalendarProvider;
  /** Shown to the recruiter, e.g. "Lark Calendar". */
  label: string;
  /** Names of required environment variables that are not set (empty = ready). Never values. */
  missing(): string[];
  schedule(input: ScheduleInput): Promise<ScheduledEvent>;
  /** Changes time and/or the link (after a new link is issued). Sends updates to attendees. */
  update(event: ScheduledEvent, input: ScheduleInput): Promise<void>;
  /** Cancels the event and notifies attendees. Succeeds if it is already gone. */
  cancel(event: ScheduledEvent): Promise<void>;
}

/**
 * A provider call failed. `message` is safe to show a recruiter and to log:
 * it never contains tokens, secrets, links or response bodies with personal data.
 */
export class CalendarError extends Error {
  constructor(
    message: string,
    readonly provider: CalendarProvider,
    readonly status?: number,
    /** Provider's own error code, if any (e.g. Lark `code`, Graph `error.code`). */
    readonly code?: string,
  ) {
    super(message);
    this.name = "CalendarError";
  }
}
