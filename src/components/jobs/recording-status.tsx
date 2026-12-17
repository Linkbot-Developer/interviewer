import { Note } from "@/components/ui/note";
import type { RecordingGap } from "@/lib/recording/availability";

/**
 * Read only. Every AI interview is recorded while the server is ready; there is nothing to switch. When it is not ready the
 * job page says plainly that its interviews are not being recorded, what is missing, and which settings fix it.
 */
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
