import { Note } from "@/components/ui/note";
import type { RecordingGap } from "@/lib/recording/availability";

/** Whether the job's AI interviews are recorded, and when not, what is missing and which settings fix it. */
export function RecordingStatus({ ready, missing }: { ready: boolean; missing: RecordingGap[] }) {
  if (ready) {
    return (
      <p className="text-caption max-w-prose text-ink-2">
        Every AI interview is recorded: the candidate&apos;s camera, their voice and the interviewer&apos;s voice, in one video file kept as long
        as the transcript. Candidates are told before they agree.
      </p>
    );
  }
  return (
    <Note tier="problem" role="note" title="Interviews are not being recorded">
      <p>Candidates who join now are interviewed without a recording until an administrator fixes this:</p>
      <ul className="mt-1 list-disc pl-5">
        {missing.map((m) => (
          <li key={m.reason}>
            {m.reason} <span className="text-ink-2">({m.settings})</span>
          </li>
        ))}
      </ul>
    </Note>
  );
}
