import { Disclosure } from "@/components/ui/sheet";
import { formatClock } from "@/lib/format";
import { INTEGRITY_LABELS, summarizeIntegrity } from "@/lib/integrity";
import type { IntegrityType } from "@/lib/db/schema";
import type { DeliveryMetrics } from "@/lib/report/schema";

type Flag = { id: number; type: IntegrityType; detail: string | null; tMs: number };

const characters = (n: number) => `${n} ${n === 1 ? "character" : "characters"} typed`;

/** Older typed_text rows hold the typed characters themselves; the page shows how many, never which. */
const timelineDetail = (f: Flag): string | null =>
  f.type === "typed_text" && f.detail && !/^\d{1,5} characters? typed$/.test(f.detail) ? characters(f.detail.length) : f.detail;

/**
 * Integrity signals, as context for a person to interpret and never as suspicion: a closed disclosure with the
 * count in its summary. Typed text is a count, not the text itself.
 */
export function IntegritySignals({ flags }: { flags: Flag[] }) {
  const sum = summarizeIntegrity(flags);
  const items: [string, string][] = [
    ["Switched tab or minimised", String(sum.tabSwitches)],
    ["Switched window or application", String(sum.windowSwitches)],
    ["Total time away", `${sum.awaySeconds}s`],
    ["Longest time away", `${sum.longestAwaySeconds}s`],
    ["Pastes", String(sum.pastes)],
    ["Copies or cuts", String(sum.copies)],
    ["Keyboard shortcuts", String(sum.shortcuts)],
    ["Typed outside an answer box", characters(sum.typedCharacters)],
    ["Long silences", String(sum.longSilences)],
    ["Camera turned off", String(sum.cameraOff)],
    ["Connection drops", String(sum.connectionDrops)],
    ["More than one screen", sum.extraDisplay ? "Yes" : "Not reported"],
  ];
  return (
    <>
      <Disclosure summary={<span id="integrity">Integrity signals</span>} meta={flags.length === 0 ? "No events" : `${flags.length} event${flags.length === 1 ? "" : "s"}`}>
        <p className="text-body text-ink-2">
          Timestamped events for you to interpret. They have innocent explanations (a notification, a dropped network, a shared laptop) and they do not affect any score. The candidate was told these are recorded.
        </p>
        {flags.length === 0 ? (
          <p className="mt-3 text-body text-ink-3">No events were recorded.</p>
        ) : (
          <>
            <h3 className="mt-4 text-callout">Session summary</h3>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3 text-body sm:grid-cols-3">
              {items.map(([k, v]) => (
                <div key={k}>
                  <dt className="text-caption text-ink-3">{k}</dt>
                  <dd className="num font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-caption text-ink-3">A web page cannot see which tab, window or application the candidate switched to, or anything typed outside this page. Counts are what the candidate&apos;s browser reported and can be incomplete.</p>
            <h3 className="mt-4 text-callout">Timeline</h3>
            <ul className="ui-divide mt-1 text-body">
              {flags.map((f) => (
                <li key={f.id} className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-3 py-2">
                  <span className="num font-mono text-caption text-ink-3">{formatClock(f.tMs)}</span>
                  <span className="min-w-0 break-words">
                    {INTEGRITY_LABELS[f.type]}
                    {timelineDetail(f) && <span className="text-ink-3"> · {timelineDetail(f)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Disclosure>
    </>
  );
}

/** Delivery metrics: coaching information only, closed by default. */
export function DeliveryMetricsSection({ metrics }: { metrics: DeliveryMetrics }) {
  return (
    <>
      <Disclosure summary={<span id="delivery">Delivery metrics</span>} meta="Optional coaching info">
        <p className="text-body text-ink-2">Not scored and excluded from the evidence summary. Pace and filler words vary with language, accent, disability and nerves, so they should not be used to compare candidates.</p>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-body sm:grid-cols-4">
          <div><dt className="text-caption text-ink-3">Answers</dt><dd className="num font-semibold">{metrics.answers}</dd></div>
          <div><dt className="text-caption text-ink-3">Average words per answer</dt><dd className="num font-semibold">{metrics.avgWordsPerAnswer}</dd></div>
          <div><dt className="text-caption text-ink-3">Filler words per 100 words</dt><dd className="num font-semibold">{metrics.fillerPer100Words}</dd></div>
          <div><dt className="text-caption text-ink-3">Words per minute</dt><dd className="num font-semibold">{metrics.wordsPerMinute ?? "n/a (text)"}</dd></div>
        </dl>
      </Disclosure>
    </>
  );
}
