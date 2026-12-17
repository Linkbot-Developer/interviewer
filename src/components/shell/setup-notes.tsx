import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";

type Tier = "problem" | "attention" | "info";

export type SetupNote = { id: string; tier: Tier; text: string; link?: { label: string; href: string } };

/** What the dashboard knows about this workspace. The caller reads the environment; this stays pure. */
export type SetupInput = {
  interviewsOff: boolean;
  demo: boolean;
  appUrlMissing: boolean;
  privacyContactMissing: boolean;
  serverSpeechMissing: boolean;
  avatarDegraded: boolean;
  /** Why AI interviews are not being recorded, in plain words (the reasons of recordingReadiness().missing). Empty: every AI interview is recorded. */
  recordingMissing: string[];
};

const SETTINGS = "/dashboard/settings";

/** The conditions of the old banners in dashboard/layout.tsx, with the wording from approved string-changes. No variable names. */
export function buildSetupNotes(i: SetupInput): SetupNote[] {
  const notes: SetupNote[] = [];
  if (i.interviewsOff) {
    notes.push({
      id: "interviews-off",
      tier: "problem",
      text: "Interviews are off because no AI model is connected. You cannot invite candidates yet. Ask your administrator to connect a model or turn on demo mode.",
    });
  } else if (i.demo) {
    notes.push({
      id: "demo",
      tier: "attention",
      text: "Demo mode: no AI model is connected, so interviews use a scripted interviewer and scorecards use a simple heuristic.",
      link: { label: "Details in Settings", href: SETTINGS },
    });
  }
  if (i.recordingMissing.length > 0) {
    notes.push({
      id: "recording",
      tier: "problem",
      text: `AI interviews are not being recorded: ${i.recordingMissing.join("; ")}. Ask your administrator. Each job's page lists what to set.`,
    });
  }
  if (i.appUrlMissing) {
    notes.push({ id: "app-url", tier: "attention", text: "Invite links cannot be made yet because the site address is not set. Ask your administrator." });
  }
  if (i.privacyContactMissing) {
    notes.push({
      id: "privacy-contact",
      tier: "attention",
      text: "No contact for candidate data requests is set. Candidates see “contact the recruiter” instead.",
      link: { label: "Add it in Settings", href: SETTINGS },
    });
  }
  if (i.serverSpeechMissing) {
    notes.push({ id: "speech", tier: "info", text: "No speech service is connected, so the interviewer uses the browser's built-in voice." });
  }
  if (i.avatarDegraded) {
    notes.push({ id: "avatar", tier: "info", text: "The video avatar is not fully set up, so candidates see the animated portrait." });
  }
  return notes;
}

const RANK: Record<Tier, number> = { problem: 2, attention: 1, info: 0 };

function worst(notes: SetupNote[]): Tier {
  return notes.reduce<Tier>((t, n) => (RANK[n.tier] > RANK[t] ? n.tier : t), "info");
}

/**
 * One quiet line in the shell: "Setup needed (n)", linking to Settings where the list lives (SetupList).
 * Not a banner: no box, no fill. Takes the colour of its most serious note. Renders nothing when there is
 * nothing to set up. Polite live region, as the banners were.
 */
export function SetupNotes(input: SetupInput) {
  const notes = buildSetupNotes(input);
  if (notes.length === 0) return null;
  const tone = worst(notes);
  return (
    <p role="status">
      <Link href={SETTINGS} className="ui-setup-line" data-tone={tone}>
        <Icon name={tone === "info" ? "info" : "alert"} size={16} />
        Setup needed ({notes.length})
      </Link>
    </p>
  );
}

/** The full list, for the top of the Settings page (f3): each note as a Note with its link. Renders nothing when empty. */
export function SetupList(input: SetupInput) {
  const notes = buildSetupNotes(input);
  if (notes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-3" aria-label="Setup needed">
      {notes.map((n) => (
        <li key={n.id}>
          {/* The links in `link` point to Settings, where this list is shown: no link here. */}
          <Note tier={n.tier}>{n.text}</Note>
        </li>
      ))}
    </ul>
  );
}
