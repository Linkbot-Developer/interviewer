"use client";

import { useEffect, useState } from "react";
import { dayAndClocks } from "./when";

/** A day and time range in the reader's zone. The server render says UTC; the browser swaps in local time on load. */
export function LocalWhen({ start, end }: { start: number; end: number }) {
  const [text, setText] = useState(() => `${dayAndClocks(start, end, "UTC")} UTC`);
  useEffect(() => setText(dayAndClocks(start, end)), [start, end]);
  return <span className="num" suppressHydrationWarning>{text}</span>;
}
