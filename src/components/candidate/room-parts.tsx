"use client";

import { useEffect, useRef, type ReactNode, type Ref } from "react";
import { rms } from "@/lib/voice/audio";
import type { RoomView, StatusTone } from "./room-view";
import * as W from "./wording";

// ---- Icons: the room's glyphs, drawn on the same 24px grid and stroke as src/components/ui/icon.tsx. ----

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
  // A receiver put down, filled so it holds its own on the red face: the call ends.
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

// ---- Controls: an icon in a round face with its name under it. The whole unit is the button (at least 64 by 76px). ----

const CONTROL = "group flex min-w-16 touch-manipulation flex-col items-center gap-1 rounded-card p-1 text-room-ink-2 hover:text-room-ink aria-pressed:text-room-ink";
const FACE =
  "grid place-items-center rounded-pill transition-[background-color,color,transform] duration-200 ease-out group-active:scale-95 motion-reduce:group-active:scale-100 contrast-more:ring-1 contrast-more:ring-room-edge";
const ROUND = "size-12 sm:size-14";
const REST = "bg-room-quiet text-room-ink group-hover:bg-room-quiet-hover group-active:bg-room-quiet-active";
const ALARM = "bg-danger text-white group-hover:bg-[#a82015] group-active:bg-[#8f1b11]";
const LIT = "bg-room-btn text-ink group-hover:bg-white group-active:bg-[#d9dbe0]";

/**
 * The three switches. Each keeps one name and says whether it is on with aria-pressed (a name that changes as well would be
 * read twice). Pressed means the thing is off: muted, camera off, sound off. Losing the microphone or the camera is shown in
 * red; sound off is a normal way to take part (captions stay), so it is only lit.
 */
export const TOGGLES = {
  mic: { label: "Mute", icon: "mic", pressedIcon: "mic-off", pressedFace: ALARM },
  camera: { label: "Camera off", icon: "cam", pressedIcon: "cam-off", pressedFace: ALARM },
  sound: { label: "Sound off", icon: "vol", pressedIcon: "vol-off", pressedFace: LIT },
} as const satisfies Record<string, { label: string; icon: RoomIconName; pressedIcon: RoomIconName; pressedFace: string }>;

export function RoomToggle({ kind, pressed, onClick }: { kind: keyof typeof TOGGLES; pressed: boolean; onClick: () => void }) {
  const t = TOGGLES[kind];
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} className={CONTROL}>
      <span className={`${FACE} ${ROUND} ${pressed ? t.pressedFace : REST}`}>
        <RoomIcon name={pressed ? t.pressedIcon : t.icon} />
      </span>
      <span className="text-caption font-medium">{t.label}</span>
    </button>
  );
}

/** End is red and wider, like the end of any call. It only opens the confirmation. */
export function EndControl({ open, onClick, buttonRef }: { open: boolean; onClick: () => void; buttonRef: Ref<HTMLButtonElement> }) {
  return (
    <button ref={buttonRef} type="button" aria-expanded={open} onClick={onClick} className={CONTROL}>
      <span className={`${FACE} h-12 w-16 sm:h-14 sm:w-20 ${ALARM}`}>
        <RoomIcon name="hang-up" />
      </span>
      <span className="text-caption font-medium">End</span>
    </button>
  );
}

/** Floats above the control bar. Keep going (focused first) and Escape close it; the red button is the only way to end. */
export function EndConfirm({ onKeepGoing, onEnd, children }: { onKeepGoing: () => void; onEnd: () => void; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-labelledby="end-question"
      aria-describedby="end-consequence"
      onKeyDown={(e) => {
        if (e.key === "Escape") onKeepGoing();
      }}
      className="absolute inset-x-3 bottom-full z-30 mx-auto mb-2 max-h-[calc(100dvh-8rem)] max-w-md overflow-y-auto rounded-sheet bg-room-tile p-6 text-left shadow-[var(--shadow-float)] ring-1 ring-room-edge/50 [animation:var(--ui-enter)_200ms_var(--ease-out)]"
    >
      <p id="end-question" className="text-title3">End the interview?</p>
      <p id="end-consequence" className="mt-2 text-room-ink-2">{W.END_DIALOG}</p>
      {/* Stacked on a phone so neither label wraps; side by side from 640px. */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <button type="button" className="ui-btn flex-1 contrast-more:border-room-edge" autoFocus onClick={onKeepGoing}>
          Keep going
        </button>
        <button type="button" className="ui-btn ui-btn-danger flex-1" onClick={onEnd}>
          End interview now
        </button>
      </div>
      <div className="mt-4 border-t border-room-quiet pt-4">{children}</div>
    </div>
  );
}

// ---- Status: whose turn it is, as an icon and a word, with the live microphone level on the candidate's turn. ----

const PILL: Record<StatusTone, string> = {
  wait: "bg-room-quiet text-room-ink-2",
  anna: "bg-room-quiet text-room-ink",
  you: "bg-room-btn text-ink",
  muted: "bg-room-warn/10 text-room-warn ring-1 ring-room-warn/40",
  blocked: "bg-room-warn/10 text-room-warn ring-1 ring-room-warn/40",
  ended: "bg-room-quiet text-room-ink-2",
};

function StatusMark({ tone }: { tone: StatusTone }) {
  switch (tone) {
    case "wait":
      return (
        <span aria-hidden className="room-dots flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-current" />
          <span className="size-1.5 rounded-full bg-current" />
          <span className="size-1.5 rounded-full bg-current" />
        </span>
      );
    case "anna":
      return (
        <span aria-hidden className="room-voice flex h-4 items-center gap-1 text-accent-on-dark">
          <span className="h-full w-1 rounded-pill bg-current" />
          <span className="h-full w-1 rounded-pill bg-current" />
          <span className="h-full w-1 rounded-pill bg-current" />
        </span>
      );
    case "you":
      return <RoomIcon name="mic" size={20} />;
    case "muted":
      return <RoomIcon name="mic-off" size={20} />;
    case "blocked":
      return <RoomIcon name="alert" size={20} />;
    case "ended":
      return null;
  }
}

export function StatusPill({ status, children }: { status: RoomView["status"]; children?: ReactNode }) {
  return (
    <p role="status" className={`text-callout inline-flex min-h-11 max-w-full items-center gap-2 rounded-pill py-2 pr-4 pl-3 transition-colors duration-200 ease-out ${PILL[status.tone]}`}>
      <StatusMark tone={status.tone} />
      <span>{status.text}</span>
      {children}
    </p>
  );
}

const BAR_WEIGHTS = [0.55, 0.8, 1, 0.8, 0.55];

/**
 * How loud the microphone is, drawn as five bars, so the candidate sees that they are heard. The bars are written straight
 * to the DOM each frame (no React state). Under reduced motion they light up instead of growing.
 */
export function MicMeter({ stream, audioContext }: { stream: MediaStream; audioContext: AudioContext }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);
    const scratch = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (still) for (const bar of bars.current) if (bar) bar.style.transform = "none";
    let level = 0;
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      // Speech is about 0.02 to 0.15 RMS; rise fast, fall slowly, like a level meter.
      const target = Math.min(1, rms(analyser, scratch) * 7);
      level += (target - level) * (target > level ? 0.5 : 0.12);
      bars.current.forEach((bar, i) => {
        if (!bar) return;
        if (still) bar.style.opacity = level > (i + 1) / (BAR_WEIGHTS.length + 1) ? "1" : "0.3";
        else bar.style.transform = `scaleY(${Math.min(1, 0.2 + level * BAR_WEIGHTS[i]! * 1.2).toFixed(3)})`;
      });
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      source.disconnect();
      analyser.disconnect();
    };
  }, [stream, audioContext]);
  return (
    <span aria-hidden className="flex h-4 items-center gap-1" data-meter>
      {BAR_WEIGHTS.map((_, i) => (
        <span key={i} ref={(el) => void (bars.current[i] = el)} className="h-full w-1 rounded-pill bg-current" style={{ transform: "scaleY(0.2)" }} />
      ))}
    </span>
  );
}

// ---- Captions: only the words of the current phase. ----

export function Captions({ view, lang }: { view: RoomView; lang: string }) {
  const { asked, caption } = view;
  const box = useRef<HTMLDivElement>(null);
  const latest = caption.who === "anna" || caption.who === "you" ? caption.text : "";
  // Long replies and answers scroll; the newest words stay in view.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [latest]);
  return (
    <div
      ref={box}
      role="group"
      aria-label="Caption text"
      tabIndex={0}
      lang={lang}
      className="ui-scroll-cue mt-3 max-h-36 min-h-16 w-full overflow-y-auto text-center text-pretty [overflow-wrap:anywhere] [@media(max-height:700px)]:max-h-24 [@media(max-height:420px)]:mt-1 [@media(max-height:420px)]:min-h-0 [@media(max-height:420px)]:max-h-14"
    >
      {asked && (
        <p className="text-room-ink-2">
          <span className="text-caption block" lang="en">
            Anna asked
          </span>
          <span className="text-callout">{asked}</span>
        </p>
      )}
      {(caption.who === "anna" || caption.who === "you") && caption.text && (
        <p className={asked ? "mt-3" : undefined}>
          <span className="text-caption block text-room-ink-2" lang="en">
            {caption.who === "anna" ? "Anna" : "You"}
          </span>
          <span className="text-title3 font-medium">{caption.text}</span>
        </p>
      )}
      {caption.who === "hint" && (
        <p className={`text-callout text-room-ink-2 ${asked ? "mt-3" : ""}`} lang="en">
          {caption.text}
        </p>
      )}
    </div>
  );
}

// ---- Self view: the candidate's camera, mirrored, as a picture-in-picture tile. ----

export function SelfView({ stream, cameraOn, name, muted }: { stream: MediaStream; cameraOn: boolean; name: string; muted: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <>
      <video ref={ref} autoPlay playsInline muted className={`size-full -scale-x-100 object-cover ${cameraOn ? "" : "hidden"}`} />
      {!cameraOn && (
        <div className="absolute inset-0 grid place-items-center">
          <span className="text-callout grid size-10 place-items-center rounded-full bg-room-quiet font-semibold sm:text-title3 sm:size-14">{name.slice(0, 1).toUpperCase()}</span>
        </div>
      )}
      <div className="text-caption absolute bottom-1 left-1 flex items-center gap-1 rounded-control bg-room/80 px-2 py-1 font-medium">
        {muted && <RoomIcon name="mic-off" size={14} className="text-room-warn" />}
        You
        {muted && <span className="sr-only">, muted</span>}
      </div>
    </>
  );
}
