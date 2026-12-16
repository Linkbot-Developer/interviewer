"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { Icon } from "@/components/ui/icon";
import { Transcript } from "@/components/transcript";
import { formatClock } from "@/lib/format";

export type RecordingProps = {
  /** Null while no piece is ready yet. */
  playlistUrl: string | null;
  captionsUrl: string;
  /** Absent for a blind second rater. */
  downloadUrl: string | null;
  /** Each turn's start in the recording, in seconds. */
  starts: { seq: number; start: number }[];
  gaps: { at: number; missingMs: number }[];
  totalS: number;
  /** Pieces still uploading or being processed. */
  pending: number;
  /** Pieces that never arrived or could not be processed. */
  missing: number;
  /** Some interviewer sentences were recreated from the transcript (the browser could not record them). */
  recreated: boolean;
  /** Sound only: a blind second rater. */
  audioOnly: boolean;
};

const SPEEDS = [1, 1.25, 1.5, 2] as const;

/**
 * hls.js wherever the browser has Media Source (Chrome, Edge, Firefox, Safari on a Mac, iPhone from iOS 17.1); the
 * browser's own HLS player only where hls.js cannot run. Chrome's built-in HLS player cannot parse these byte-range fMP4
 * pieces once it seeks (DEMUXER_ERROR_COULD_NOT_PARSE), so it is not used even though it says it can play them.
 */
function useHls(video: HTMLVideoElement | null, url: string | null) {
  const [failed, setFailed] = useState<string | null>(null);
  const error = url !== null && failed === url;
  const setError = (on: boolean) => on && setFailed(url);
  useEffect(() => {
    if (!video || !url) return;
    let destroy = () => {};
    let cancelled = false;
    const native = () => {
      if (video.canPlayType("application/vnd.apple.mpegurl")) video.src = url;
      else setError(true);
    };
    void import("hls.js").then(
      ({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) return native();
        const hls = new Hls({ enableWorker: false });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (data.fatal) setError(true);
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
  return error;
}

/** The recording beside the transcript: a turn's time plays from there, and the turn being played is marked. */
export function RecordingReview({ recording, transcript }: { recording: RecordingProps; transcript: ComponentProps<typeof Transcript> }) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const error = useHls(video, recording.playlistUrl);
  const [activeSeq, setActiveSeq] = useState<number | null>(null);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const following = useRef(false);
  const starts = useMemo(() => new Map(recording.starts.map((s) => [s.seq, s.start])), [recording.starts]);

  useEffect(() => {
    if (!video) return;
    const onTime = () => {
      const t = video.currentTime;
      let current: number | null = null;
      for (const s of recording.starts) {
        if (s.start <= t + 0.05) current = s.seq;
        else break;
      }
      setActiveSeq((prev) => (prev === current ? prev : current));
    };
    video.addEventListener("timeupdate", onTime);
    return () => video.removeEventListener("timeupdate", onTime);
  }, [video, recording.starts]);

  // While playing after a jump from the transcript, the marked turn stays in view.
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

  // Parts still being saved or processed: the page refreshes itself until they are in, unless the reviewer is watching.
  const router = useRouter();
  useEffect(() => {
    if (recording.pending === 0) return;
    const timer = setInterval(() => {
      if (!video || video.paused) router.refresh();
    }, 5_000);
    return () => clearInterval(timer);
  }, [recording.pending, router, video]);

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <section aria-labelledby="recording-h" className="xl:sticky xl:top-4 xl:self-start">
        <h3 id="recording-h" className="text-callout mb-2 text-ink">
          Recording
        </h3>
        <div className={recording.audioOnly ? "rounded-control bg-desk p-3" : "overflow-hidden rounded-control bg-ink"}>
          {recording.audioOnly && (
            <p className="text-caption mb-2 flex items-center gap-2 text-ink-2">
              <Icon name="info" size={14} />
              Sound only, with captions. The video is not shown during a second rating.
            </p>
          )}
          <video ref={setVideo} controls playsInline preload="metadata" className={recording.audioOnly ? "h-12 w-full" : "aspect-video w-full"} aria-label="Interview recording">
            <track kind="captions" src={recording.captionsUrl} srcLang={transcript.lang ?? "en"} label="Transcript" default={recording.audioOnly} />
          </video>
        </div>
        {error && <p className="text-caption mt-2 text-ink-2">This browser cannot play the recording. Try a current Chrome, Edge, Safari or Firefox.</p>}
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-caption text-ink-2">
          <label className="flex items-center gap-2">
            Speed
            <select className="ui-field w-auto py-1" value={speed} onChange={(e) => setSpeed(Number(e.target.value) as (typeof SPEEDS)[number])}>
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
          {recording.recreated && <li>Some of the interviewer&apos;s sentences were added afterwards from the transcript, in the same voice, because the candidate&apos;s browser could not record them.</li>}
        </ul>
      </section>
      <div className="min-w-0">
        <Transcript {...transcript} starts={starts} onSeek={seek} activeSeq={activeSeq} />
      </div>
    </div>
  );
}
