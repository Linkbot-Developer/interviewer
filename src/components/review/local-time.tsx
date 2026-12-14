"use client";

import { useEffect, useState } from "react";

const utc = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
const local = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * hh:mm in the reader's own time zone. The server cannot know it, so the first render says UTC (what the
 * server can state truthfully) and the browser swaps in local time right after it loads.
 */
export function LocalTime({ ms }: { ms: number }) {
  const [text, setText] = useState(() => utc(ms));
  useEffect(() => setText(local(ms)), [ms]);
  return <span className="num" suppressHydrationWarning>{text}</span>;
}
