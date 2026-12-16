"use client";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/sheet";
import { RichText } from "./rich";
import type { CandidateConfig } from "./types";
import * as W from "./wording";

export const PART_TITLES = ["What is captured", "What is not scored", "Who sees the result", "How long it is kept", "Other companies that process your data", "Your choices"] as const;

/**
 * Which parts are open on first load (approved-wording section Q1, rev 5). "Your choices" stays open: it holds the voice-only and
 * typing option, the stop control, the rights and the contact, and extra time or a person-led interview must be asked for before
 * starting. This is the one place that decides; all true or all false is a one-line change.
 */
export const DEFAULT_PARTS_OPEN: boolean[] = [false, false, false, false, false, true];

/** The neutral facts above the full notice. Each restates a sentence of the approved notice (approved-wording K); none adds a claim. */
export function inShort(ctx: W.Ctx, multiStage = false): string[] {
  return [
    "Anna is an AI, not a human. A person decides, not the AI.",
    ctx.recorded ? W.IN_SHORT_MEDIA_RECORDED : W.IN_SHORT_MEDIA,
    "We also note session signals, such as leaving this tab, copying and pasting, and what you type outside an answer box. The recruiter reads these notes. They do not change any score.",
    `Recruiters at ${ctx.agency} see the result and may share it with the employer they are hiring for. The services listed under “Other companies that process your data” handle your data too.`,
    // Fact 5 is the one variant for a multi-stage application (approved R3); facts 1 to 4 are the same text.
    multiStage ? W.stageInShortKept(ctx) : `We delete the transcript, summary, session signals and your personal details ${ctx.days} days after your interview. ${W.STOP_CUE}`,
  ];
}

const list = "mt-2 list-disc space-y-2 pl-6";

/**
 * The layered notice: "In short", then the six parts as disclosures. The parts that are open on first load come from the caller
 * (DEFAULT_PARTS_OPEN: "Your choices" open, the other five closed; approved-wording Q1). Every part stays in the DOM and the tab
 * order before the consent box, with its state announced; "Open all parts" opens or closes the lot.
 */
export function NoticeParts({ config, open, onOpenChange }: { config: CandidateConfig; open: boolean[]; onOpenChange: (next: boolean[]) => void }) {
  const ctx: W.Ctx = { agency: config.agencyName, days: config.retentionDays, contact: config.privacyContact, recorded: config.recorded };
  const allOpen = open.every(Boolean);
  const set = (index: number, value: boolean) => onOpenChange(open.map((v, i) => (i === index ? value : v)));
  const multiStage = Boolean(config.stage);
  const kept = multiStage ? W.stageKeptFor({ ...ctx, capDays: config.retentionCapDays }) : W.keptFor(ctx);
  const processorLines = config.processors;

  const parts: React.ReactNode[] = [
    <>
      <ul className={list}>
        {W.captured(config.recorded).map((item) => (
          <li key={item.lead}>
            <strong className="font-semibold text-ink">{item.lead}</strong> {item.text}
          </li>
        ))}
      </ul>
      <p className="mt-4">
        <strong className="font-semibold text-ink">{W.SIGNALS.lead}</strong> {W.SIGNALS.text}
      </p>
      <ul className={list}>
        {W.SIGNALS.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p className="mt-3">{W.SIGNALS.close}</p>
    </>,
    <>
      <ul className={list}>
        {W.NOT_SCORED.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p className="mt-3">{W.NOT_SCORED.close}</p>
    </>,
    <p>{W.whoSeesResult(ctx)}</p>,
    <>
      <p>{kept.lead}</p>
      <p className="mt-3">{kept.intro}</p>
      <ul className={list}>
        {kept.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </>,
    processorLines.length === 0 ? (
      <p>{W.processorsNone(ctx)}</p>
    ) : (
      <>
        <p>{W.processorsIntro(ctx)}</p>
        <ul className={list}>
          {processorLines.map((p) => (
            <li key={p.name}>
              <strong className="font-semibold text-ink">{p.name}</strong> receives {p.receives}.{p.when === "voice" && config.allowText && ` ${W.NOT_USED_IF_TYPING}`}
            </li>
          ))}
        </ul>
      </>
    ),
    <ul className={list}>
      <li>{config.allowText ? W.CHOICE_TYPING : W.CHOICE_VOICE}</li>
      <li>{multiStage ? W.STAGE_CHOICE_STOP : W.choiceStop(config.recorded)}</li>
      <li>
        <RichText value={W.choiceRights(ctx)} />
      </li>
    </ul>,
  ];

  return (
    <>
      {/* The first layer: the five approved facts, one per line with room between them. No card, no cuts. */}
      <section aria-labelledby="in-short" className="mt-8">
        <h2 id="in-short" className="text-title3">
          In short
        </h2>
        <ul className="mt-3 list-disc space-y-3 pl-6 text-ink">
          {inShort(ctx, multiStage).map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      </section>

      {/* The second layer: the six approved parts, one row each. Rows are controls in the tab order before the consent box. */}
      <div className="mt-8 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="text-title3">The full notice</h2>
        <Button type="button" variant="quiet" onClick={() => onOpenChange(PART_TITLES.map(() => !allOpen))}>
          {allOpen ? "Close all parts" : "Open all parts"}
        </Button>
      </div>
      <div className="mt-2 border-b border-rule">
        {PART_TITLES.map((title, i) => (
          <div key={title} className="border-t border-rule">
            <Disclosure summary={<span className="text-callout">{title}</span>} open={open[i]} onToggle={(value) => set(i, value)}>
              <div className="text-ink-2">{parts[i]}</div>
            </Disclosure>
          </div>
        ))}
      </div>
    </>
  );
}
