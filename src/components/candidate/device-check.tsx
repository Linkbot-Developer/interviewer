"use client";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RichText } from "./rich";
import type { CandidateConfig } from "./types";
import type { Device } from "./use-lobby-devices";

/** The microphone's state and live level, and the optional speaker test. */
export function DeviceList({ mic, level, heardSound, speakerTested, onTestSpeaker }: { mic: Device; level: number; heardSound: boolean; speakerTested: boolean; onTestSpeaker: () => void }) {
  const percent = Math.round(level * 100);
  return (
    <ul className="mt-6 divide-y divide-rule">
      <li className="py-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-callout inline-flex items-center gap-2">
            <Icon name="mic" size={20} />
            Microphone
          </span>
          <DeviceState state={mic} />
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-rule" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div className="h-full bg-ok transition-[width] duration-100 motion-reduce:transition-none" style={{ width: `${percent}%` }} />
        </div>
        <p role="status" className="text-caption mt-1 min-h-5 text-ink-3">
          {mic === "ok" ? (heardSound ? "We can hear you." : "Say something to test it.") : ""}
        </p>
      </li>
      <li className="flex items-center justify-between gap-3 py-3">
        <span className="text-callout inline-flex items-center gap-2">
          <Icon name="vol" size={20} />
          Speakers (optional)
        </span>
        <Button type="button" onClick={onTestSpeaker}>
          {speakerTested ? "Play again" : "Play test sound"}
        </Button>
      </li>
    </ul>
  );
}

function DeviceState({ state }: { state: Device }) {
  if (state === "ok")
    return (
      <span className="text-caption inline-flex items-center gap-1 font-medium text-ok">
        <Icon name="check" size={16} />
        Working
      </span>
    );
  if (state === "blocked")
    return (
      <span className="text-caption inline-flex items-center gap-1 font-medium text-problem">
        <Icon name="alert" size={16} />
        Not available
      </span>
    );
  return (
    <span className="text-caption inline-flex items-center gap-1 font-medium text-ink-3">
      <Icon name="info" size={16} />
      Not checked
    </span>
  );
}

export function CannotSpeak({ config }: { config: CandidateConfig }) {
  return (
    <section aria-labelledby="cannot-speak" className="mt-8">
      <h2 id="cannot-speak" className="text-callout">
        If you cannot answer by speaking
      </h2>
      <p className="mt-2 text-ink-2">
        Ask for a different way to take part before you join.{" "}
        {config.privacyContact ? (
          <>
            Contact {config.agencyName}: <RichText value={[{ strong: config.privacyContact }]} mailto />.
          </>
        ) : (
          <>Contact the recruiter at {config.agencyName} who sent you this link.</>
        )}
      </p>
    </section>
  );
}
