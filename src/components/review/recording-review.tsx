"use client";

import { useRouter } from "next/navigation";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { Sheet } from "@/components/ui/sheet";
import { formatClock } from "@/lib/format";

export type RecordingProps = {
  playlistUrl: string | null;
  captionsUrl: string;
  downloadUrl: string | null;
  /** Each turn's start in the recording, in seconds. */
  starts: { seq: number; start: number }[];
  gaps: { at: number; missingMs: number }[];
  totalS: number;
  /** Pieces still uploading or being processed. */
  pending: number;
  /** Pieces that never arrived or could not be processed. */
  missing: number;
  unrecorded: boolean;
  recreated: boolean;
  audioOnly: boolean;
};

const SPEEDS = [1, 1.25, 1.5, 2] as const;
type Speed = (typeof SPEEDS)[number];

/** Plays the HLS playlist in the video with hls.js, or with the browser's own HLS player where hls.js cannot run. Returns true once playback has failed. */
function useHls(video: HTMLVideoElement | null, url: string | null) {
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!video || !url) return;
    let destroy = () => {};
    let cancelled = false;
    const fail = () => setFailed(url);
    const native = () => {
      if (video.canPlayType("application/vnd.apple.mpegurl")) video.src = url;
      else fail();
    };
    void import("hls.js").then(
      ({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) return native();
        const hls = new Hls({ enableWorker: false });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (data.fatal) fail();
        });
        hls.loadSource(url);
        hls.attachMedia(video);
        destroy = () => hls.destroy();
      },
      () => !cancelled && native(),
    );
    return () => {
      cancelled = true;
      destroy();
      video.removeAttribute("src");
    };
  }, [video, url]);
  return url !== null && failed === url;
}

type Playback = {
  recording: RecordingProps;
  lang: string;
  setVideo: (video: HTMLVideoElement | null) => void;
  error: boolean;
  speed: Speed;
  setSpeed: (speed: Speed) => void;
  /** Plays the recording from this many seconds in, and keeps the turn being played in view. */
  seek: (seconds: number) => void;
  starts: ReadonlyMap<number, number>;
  activeSeq: number | null;
};

const PlaybackContext = createContext<Playback | null>(null);

/** The playback the transcript shares with the player, or null outside a recorded interview's review. */
export const useRecordingPlayback = () => use(PlaybackContext);

/** Wraps both columns of the review page so the transcript's times play the recording and the turn being played is marked. Without a recording it returns the columns as they are. */
export function RecordingReview({ recording, lang, children }: { recording: RecordingProps | null; lang: string; children: ReactNode }) {
  return recording ? (
    <Playback recording={recording} lang={lang}>
      {children}
    </Playback>
  ) : (
    children
  );
}

/** The seq of the last turn that starts at or before t seconds. */
function seqAt(starts: RecordingProps["starts"], t: number): number | null {
  let current: number | null = null;
  for (const s of starts) {
    if (s.start > t + 0.05) break;
    current = s.seq;
  }
  return current;
}

function Playback({ recording, lang, children }: { recording: RecordingProps; lang: string; children: ReactNode }) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const error = useHls(video, recording.playlistUrl);
  const [activeSeq, setActiveSeq] = useState<number | null>(null);
  const [speed, setSpeed] = useState<Speed>(1);
  const following = useRef(false);
  const starts = useMemo(() => new Map(recording.starts.map((s) => [s.seq, s.start])), [recording.starts]);

  useEffect(() => {
    if (!video) return;
    const onTime = () => setActiveSeq(seqAt(recording.starts, video.currentTime));
    video.addEventListener("timeupdate", onTime);
    return () => video.removeEventListener("timeupdate", onTime);
  }, [video, recording.starts]);

  useEffect(() => {
    if (activeSeq == null || !following.current || !video || video.paused) return;
    document.getElementById(`turn-${activeSeq}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeSeq, video]);

  const seek = useCallback(
    (seconds: number) => {
      if (!video) return;
      following.current = true;
      video.currentTime = seconds;
      void video.play().catch(() => {});
      video.focus({ preventScroll: true });
    },
    [video],
  );

  useEffect(() => {
    if (video) video.playbackRate = speed;
  }, [video, speed]);

  const router = useRouter();
  useEffect(() => {
    if (recording.pending === 0) return;
    const timer = setInterval(() => {
      if (!video || video.paused) router.refresh();
    }, 5_000);
    return () => clearInterval(timer);
  }, [recording.pending, router, video]);

  const playback = useMemo(() => ({ recording, lang, setVideo, error, speed, setSpeed, seek, starts, activeSeq }), [recording, lang, error, speed, seek, starts, activeSeq]);
  return <PlaybackContext value={playback}>{children}</PlaybackContext>;
}

/** The recording, in its own column beside the transcript. Inside RecordingReview only. */
export function RecordingPlayer() {
  const playback = use(PlaybackContext);
  if (!playback) throw new Error("RecordingPlayer needs RecordingReview around it");
  const { recording } = playback;
  return (
    <Sheet labelledBy="recording">
      <h2 id="recording" className="text-title3 mb-3 scroll-mt-4">
        Recording
      </h2>
      {recording.playlistUrl === null && recording.pending === 0 ? (
        <p className="text-caption text-ink-2" role="note">
          {recording.unrecorded
            ? "The candidate's browser could not record this interview, so there is no video. The transcript is complete."
            : "The recording of this interview could not be saved. The transcript is complete."}
        </p>
      ) : (
        <Player playback={playback} />
      )}
    </Sheet>
  );
}

function Player({ playback: { recording, lang, setVideo, error, speed, setSpeed, seek } }: { playback: Playback }) {
  return (
    <>
      <div className={recording.audioOnly ? "rounded-control bg-desk p-3" : "overflow-hidden rounded-control bg-ink"}>
        {recording.audioOnly && (
          <p className="text-caption mb-2 flex items-center gap-2 text-ink-2">
            <Icon name="info" size={14} />
            Sound only, with captions. The video is not shown during a second rating.
          </p>
        )}
        <video ref={setVideo} controls playsInline preload="metadata" className={recording.audioOnly ? "h-12 w-full" : "aspect-video w-full"} aria-label="Interview recording">
          <track kind="captions" src={recording.captionsUrl} srcLang={lang} label="Transcript" default={recording.audioOnly} />
        </video>
      </div>
      {error && <p className="text-caption mt-2 text-ink-2">This browser cannot play the recording. Try a current Chrome, Edge, Safari or Firefox.</p>}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-caption text-ink-2">
        <label className="flex items-center gap-2">
          Speed
          <select className="ui-field w-auto py-1" value={speed} onChange={(e) => setSpeed(Number(e.target.value) as Speed)}>
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        </label>
        <span className="num">{formatClock(recording.totalS * 1000)} recorded</span>
        {recording.downloadUrl && (
          <a href={recording.downloadUrl} className="text-accent-ink underline underline-offset-4">
            Download (MP4)
          </a>
        )}
      </div>
      <ul className="mt-3 space-y-1 text-caption text-ink-2">
        {recording.pending > 0 && <li role="status">Part of the recording is still being saved or processed. This page updates when it is ready.</li>}
        {recording.gaps.map((g) => (
          <li key={g.at}>
            <button type="button" className="num underline underline-offset-4" onClick={() => seek(g.at)}>
              {formatClock(g.at * 1000)}
            </button>{" "}
            Not recorded for {Math.max(1, Math.round(g.missingMs / 1000))} s, for example after a lost connection or a reload. The transcript covers this time.
          </li>
        ))}
        {recording.missing > 0 && recording.gaps.length === 0 && <li>Part of the recording could not be saved. The transcript is complete.</li>}
        {recording.unrecorded && <li>The candidate&apos;s browser stopped recording partway through. The transcript covers the rest of the interview.</li>}
        {recording.recreated && <li>Some of the interviewer&apos;s sentences were added afterwards from the transcript, in the same voice, because the candidate&apos;s browser could not record them.</li>}
      </ul>
    </>
  );
}
