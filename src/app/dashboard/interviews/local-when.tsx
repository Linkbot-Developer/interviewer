"use client";

import { useEffect, useState } from "react";

const say = (start: number, end: number, timeZone?: string) => {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" }).format(start);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${day}, ${clock.format(start)} to ${clock.format(end)}${timeZone ? " UTC" : ""}`;
};

/** A day and time range in the reader's zone. The server render says UTC; the browser swaps in local time on load. */
export function LocalWhen({ start, end }: { start: number; end: number }) {
  const [text, setText] = useState(() => say(start, end, "UTC"));
  useEffect(() => setText(say(start, end)), [start, end]);
  return <span className="num" suppressHydrationWarning>{text}</span>;
}
