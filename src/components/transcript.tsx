"use client";

import { Fragment, useMemo, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { useRecordingPlayback } from "@/components/review/recording-review";
import { evidenceSpans, provenanceCaption, searchSpans, transcriptBarNote, type TurnSource } from "@/components/review/transcript-parts";
import { formatClock } from "@/lib/format";

type Line = { seq: number; role: "interviewer" | "candidate"; text: string; tMs: number; round: string; source?: TurnSource };

/**
 * The interview as it happened. A candidate's words are in the serif, tagged with the interview's language
 * (the serif gives way to the sans for ja, zh and ko); the interviewer's are sans. A turn says where it came
 * from only when that is not the usual way for this interview. Search hits are underlined on a desk tint;
 * the yellow wash is only for words the AI quoted as evidence. A quote's link lands on `#turn-N`, which is outlined.
 * Inside a recorded interview's review (RecordingReview), each time plays the recording from that turn, and the turn
 * being played is marked.
 */
export function Transcript({
  lines,
  candidateName,
  interviewerLabel = "AI interviewer",
  lang,
  defaultSource = "voice",
  evidence = [],
}: {
  lines: Line[];
  candidateName: string;
  interviewerLabel?: string;
  /** BCP 47 code of the interview language, for `lang` on the candidate's words. */
  lang?: string;
  /** What an answer normally is in this interview: "voice", or "text" for an interview taken by typing before typed answers were retired. */
  defaultSource?: "voice" | "text";
  /** Verified quotes, by the turn they were found in. */
  evidence?: { seq: number; quote: string }[];
}) {
  const playback = useRecordingPlayback();
  const [query, setQuery] = useState("");
  const q = query.trim();
  const shown = useMemo(() => (q ? lines.filter((l) => l.text.toLowerCase().includes(q.toLowerCase())) : lines), [lines, q]);
  const quotesBySeq = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const e of evidence) m.set(e.seq, [...(m.get(e.seq) ?? []), e.quote]);
    return m;
  }, [evidence]);
  const barNote = transcriptBarNote(lines.map((l) => ({ role: l.role, source: l.source ?? null })));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <input
          type="search"
          className="ui-field max-w-sm"
          placeholder="Search the transcript"
          aria-label="Search the transcript"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="num text-body text-ink-2" role="status">
          {q ? `${shown.length} of ${lines.length} messages match` : `${lines.length} messages`}
        </span>
      </div>
      {barNote && (
        <p className="mt-2 flex items-start gap-2 text-caption text-ink-2">
          <Icon name="info" size={14} />
          {barNote}
        </p>
      )}
      <ol className="mt-4">
        {shown.map((line, i) => {
          const newRound = i === 0 || shown[i - 1]!.round !== line.round;
          const candidate = line.role === "candidate";
          const caption = candidate ? provenanceCaption(line.source ?? null, defaultSource) : null;
          const spans = searchSpans(evidenceSpans(line.text, candidate ? quotesBySeq.get(line.seq) ?? [] : []), q);
          const start = playback?.starts.get(line.seq);
          return (
            <Fragment key={line.seq}>
              {newRound && !q && (
                <li role="presentation" className="sticky top-0 z-10 -mx-1 bg-sheet px-1 pt-4 pb-2">
                  <h3 className="text-caption font-semibold tracking-wide text-ink-3 uppercase">{line.round}</h3>
                </li>
              )}
              <li
                id={`turn-${line.seq}`}
                aria-current={playback?.activeSeq === line.seq ? "true" : undefined}
                className="scroll-mt-16 rounded-control px-2 py-2 target:bg-desk target:outline-2 target:outline-ink aria-[current]:bg-desk"
              >
                <div className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-3">
                  {playback && start !== undefined ? (
                    <button
                      type="button"
                      className="num -mx-1 self-start rounded-control px-1 pt-1 text-left font-mono text-caption text-accent-ink underline underline-offset-4 hover:bg-desk"
                      aria-label={`Play the recording from ${formatClock(line.tMs)}, ${candidate ? candidateName : interviewerLabel}`}
                      onClick={() => playback.seek(start)}
                    >
                      {formatClock(line.tMs)}
                    </button>
                  ) : (
                    <span className="num pt-1 font-mono text-caption text-ink-3">{formatClock(line.tMs)}</span>
                  )}
                  <div className="min-w-0">
                    <p className="text-caption">
                      <span className={candidate ? "font-semibold text-ink" : "font-semibold text-ink-3"}>{candidate ? candidateName : interviewerLabel}</span>
                      {caption && <span className="text-ink-2"> · {caption}</span>}
                    </p>
                    <p
                      lang={candidate ? lang : undefined}
                      className={`${candidate ? "said text-body text-ink" : "text-body text-ink-2"} break-words whitespace-pre-wrap [overflow-wrap:anywhere]`}
                    >
                      {spans.map((s, k) => {
                        const cls = [s.evidence ? "wash" : "", s.hit ? "bg-desk underline decoration-ink decoration-2 underline-offset-2" : ""].filter(Boolean).join(" ");
                        return cls ? <span key={k} className={cls}>{s.text}</span> : <Fragment key={k}>{s.text}</Fragment>;
                      })}
                    </p>
                  </div>
                </div>
              </li>
            </Fragment>
          );
        })}
        {shown.length === 0 && <li className="text-body text-ink-3">Nothing in the transcript matches “{q}”.</li>}
      </ol>
    </div>
  );
}
