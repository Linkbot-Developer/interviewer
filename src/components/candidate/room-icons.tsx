// The room's icons, drawn on the same 24px grid and stroke as src/components/ui/icon.tsx.

import type { ReactNode } from "react";

export type RoomIconName = "mic" | "mic-off" | "cam" | "cam-off" | "vol" | "vol-off" | "hang-up" | "alert";

const MIC = (
  <>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0" />
    <path d="M12 18v3" />
  </>
);
const CAM = (
  <>
    <rect x="3" y="6" width="13" height="12" rx="2" />
    <path d="M16 10l5-3v10l-5-3" />
  </>
);
const SPEAKER = <path d="M4 10v4h4l5 4V6l-5 4z" />;

const GLYPHS: Record<RoomIconName, ReactNode> = {
  mic: MIC,
  "mic-off": (
    <>
      {MIC}
      <path d="M4 4l16 16" />
    </>
  ),
  cam: CAM,
  "cam-off": (
    <>
      {CAM}
      <path d="M3 3l18 18" />
    </>
  ),
  vol: (
    <>
      {SPEAKER}
      <path d="M16.5 9a4 4 0 0 1 0 6" />
      <path d="M19 6.5a7.5 7.5 0 0 1 0 11" />
    </>
  ),
  "vol-off": (
    <>
      {SPEAKER}
      <path d="M16.5 10l4 4M20.5 10l-4 4" />
    </>
  ),
  "hang-up": <path fill="currentColor" d="M2 12.2c5.5-5 14.5-5 20 0l-2.1 2.9c-.35.45-.95.6-1.45.38l-2.9-1.3c-.45-.2-.7-.6-.7-1.05v-2.03c-1.85-.55-3.85-.55-5.7 0v2.03c0 .45-.25.85-.7 1.05l-2.9 1.3c-.5.22-1.1.07-1.45-.38z" />,
  alert: (
    <>
      <path d="M12 4l9 16H3z" />
      <path d="M12 10v4.5" />
      <path d="M12 17.5h.01" />
    </>
  ),
};

export function RoomIcon({ name, size = 24, className }: { name: RoomIconName; size?: 14 | 20 | 24; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={size < 16 ? 2 : 1.5} strokeLinecap="round" strokeLinejoin="round" focusable="false" aria-hidden data-icon={name} className={`shrink-0 ${className ?? ""}`}>
      {GLYPHS[name]}
    </svg>
  );
}
