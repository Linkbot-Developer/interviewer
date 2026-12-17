/** "Mon 1 Jan, 09:00 to 10:00" in the given time zone, or the runtime's zone when none is given. Throws on an unknown zone. */
export function dayAndClocks(start: Date | number, end: Date | number, timeZone?: string): string {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" }).format(start);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${day}, ${clock.format(start)} to ${clock.format(end)}`;
}
