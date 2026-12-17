import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";

type Tier = "problem" | "attention" | "info";

type SetupNote = { id: string; tier: Tier; text: string; link?: { label: string; href: string } };

export type SetupInput = {
  interviewsOff: boolean;
  demo: boolean;
  appUrlMissing: boolean;
  privacyContactMissing: boolean;
  serverSpeechMissing: boolean;
  avatarDegraded: boolean;
  /** Plain-word reasons AI interviews are not recorded. Empty when every AI interview is recorded. */
  recordingMissing: string[];
};

const SETTINGS = "/dashboard/settings";

export function buildSetupNotes(i: SetupInput): SetupNote[] {
  const candidates: [applies: boolean, note: SetupNote][] = [
    [
      i.interviewsOff,
      {
        id: "interviews-off",
        tier: "problem",
        text: "Interviews are off because no AI model is connected. You cannot invite candidates yet. Ask your administrator to connect a model or turn on demo mode.",
      },
    ],
    [
      !i.interviewsOff && i.demo,
      {
        id: "demo",
        tier: "attention",
        text: "Demo mode: no AI model is connected, so interviews use a scripted interviewer and scorecards use a simple heuristic.",
        link: { label: "Details in Settings", href: SETTINGS },
      },
    ],
    [
      i.recordingMissing.length > 0,
      {
        id: "recording",
        tier: "problem",
        text: `AI interviews are not being recorded: ${i.recordingMissing.join("; ")}. Ask your administrator. Each job's page lists what to set.`,
      },
    ],
    [i.appUrlMissing, { id: "app-url", tier: "attention", text: "Invite links cannot be made yet because the site address is not set. Ask your administrator." }],
    [
      i.privacyContactMissing,
      {
        id: "privacy-contact",
        tier: "attention",
        text: "No contact for candidate data requests is set. Candidates see “contact the recruiter” instead.",
        link: { label: "Add it in Settings", href: SETTINGS },
      },
    ],
    [i.serverSpeechMissing, { id: "speech", tier: "info", text: "No speech service is connected, so the interviewer uses the browser's built-in voice." }],
    [i.avatarDegraded, { id: "avatar", tier: "info", text: "The video avatar is not fully set up, so candidates see the animated portrait." }],
  ];
  return candidates.filter(([applies]) => applies).map(([, note]) => note);
}

const RANK: Record<Tier, number> = { problem: 2, attention: 1, info: 0 };

function mostSeriousTier(notes: SetupNote[]): Tier {
  return notes.reduce<Tier>((t, n) => (RANK[n.tier] > RANK[t] ? n.tier : t), "info");
}

/** The "Setup needed (n)" link to Settings, toned by its most serious note. Renders nothing when there are no notes. */
export function SetupNotes(input: SetupInput) {
  const notes = buildSetupNotes(input);
  if (notes.length === 0) return null;
  const tone = mostSeriousTier(notes);
  return (
    <p role="status">
      <Link href={SETTINGS} className="ui-setup-line" data-tone={tone}>
        <Icon name={tone === "info" ? "info" : "alert"} size={16} />
        Setup needed ({notes.length})
      </Link>
    </p>
  );
}

/** Every setup note as a Note, for the Settings page. Renders nothing when there are no notes. */
export function SetupList(input: SetupInput) {
  const notes = buildSetupNotes(input);
  if (notes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-3" aria-label="Setup needed">
      {notes.map((n) => (
        <li key={n.id}>
          <Note tier={n.tier}>{n.text}</Note>
        </li>
      ))}
    </ul>
  );
}
