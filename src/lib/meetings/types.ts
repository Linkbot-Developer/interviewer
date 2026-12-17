// Types shared by the calendar adapters that deliver an AI interview through the agency's own calendar system.

export type CalendarProvider = "lark" | "google" | "microsoft";

export interface ScheduleInput {
  title: string;
  description: string;
  joinUrl: string;
  joinLabel?: string;
  start: Date;
  end: Date;
  timeZone: string;
  candidate: { name: string; email: string };
  organizerEmail: string;
  organizerId?: string;
  idempotencyKey: string;
}

export interface ScheduledEvent {
  provider: CalendarProvider;
  eventId: string;
  calendarId: string;
}

export interface BusyWindow {
  start: Date;
  end: Date;
}

export type Rsvp = "accepted" | "declined" | "tentative" | "pending";

export interface EventStatus {
  gone: boolean;
  start?: Date;
  end?: Date;
  recruiter: Rsvp | null;
  candidate: Rsvp | null;
}

export interface CalendarAdapter {
  provider: CalendarProvider;
  label: string;
  /** Names of required environment variables that are not set (empty = ready). Never values. */
  missing(): string[];
  schedule(input: ScheduleInput): Promise<ScheduledEvent>;
  /** Changes the time or the link and sends updates to attendees. */
  update(event: ScheduledEvent, input: ScheduleInput): Promise<void>;
  /** Cancels the event and notifies attendees. Succeeds if it is already gone. */
  cancel(event: ScheduledEvent): Promise<void>;
  /** When this person is busy between `from` and `to`. */
  busy?(who: { id?: string; email?: string }, from: Date, to: Date): Promise<BusyWindow[]>;
  /** The event as the calendar holds it now: time and answers. */
  inspect?(event: ScheduledEvent): Promise<EventStatus>;
}

export const ORGANIZER_UNKNOWN = "organizer_unknown";

export class CalendarError extends Error {
  constructor(
    message: string,
    readonly provider: CalendarProvider,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "CalendarError";
  }
}
