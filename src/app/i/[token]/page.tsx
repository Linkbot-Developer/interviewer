import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { googleCalendarUrl } from "@/lib/ics";
import { interviewEventForToken, liveLink } from "@/lib/interview-event";
import { slots } from "@/lib/timing";
import { eq } from "drizzle-orm";
import { CandidateFlow } from "@/components/candidate/flow";
import type { CandidateConfig, Stage } from "@/components/candidate/types";
import { applyStageView } from "@/components/candidate/stage-map";
import { accentStyle, DEFAULT_ACCENT } from "@/components/ui/accent";
import { loadStageContext } from "@/lib/stages/api";
import { loadSessionJob } from "@/lib/stages/guide";
import { noticeVersionFor } from "@/lib/stages/notice";
import { recordingProcessor, sessionRecords } from "@/lib/recording/availability";
import { languageLabel } from "@/lib/branding";
import { getDb } from "@/lib/db";
import { jobs, settings } from "@/lib/db/schema";
import { appUrl, capabilities } from "@/lib/env";
import { effectiveMeetingNoticeVersion, effectiveNoticeVersion, processors } from "@/lib/processors";
import { touch } from "@/lib/interview/session";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { stagesMaxRetentionDays } from "@/lib/retention";
import { CANDIDATE_COOKIE, candidateFromSession, findByToken, inviteStatus } from "@/lib/invite";

export const metadata: Metadata = { title: "Interview", referrer: "no-referrer" };

export default async function CandidatePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getDb();
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const caps = capabilities();
  const accent = cfg?.accentColor ?? DEFAULT_ACCENT;

  const found = await findByToken(db, token);
  const jobRow = found && !found.deletedAt ? (await db.select().from(jobs).where(eq(jobs.id, found.jobId)))[0] : undefined;
  // The job as this link's session sees it: a stage link shows its own stage's length and round count. Any other link gets the job unchanged.
  const job = found && jobRow ? await loadSessionJob(db, jobRow, found) : undefined;

  let stage: Stage = { kind: "invalid" };
  if (found && job && found.kind === "meeting") {
    // A meeting interview: the link only records consent to transcript processing.
    stage = found.tokenExpiresAt.getTime() <= Date.now() ? { kind: "expired" } : { kind: "meeting" };
  } else if (found && job) {
    const fromCookie = await candidateFromSession(db, (await cookies()).get(CANDIDATE_COOKIE)?.value);
    if (fromCookie?.id === found.id) {
      // Same browser that started the interview: resume, or show the closing screen. Every room is voice only, also for an
      // interview that an older build started in text mode.
      const current = await touch(db, fromCookie, (job.lengthMinutes * fromCookie.timeFactor) / 100);
      stage = current.status === "completed" ? { kind: "closed", reason: current.endedReason } : { kind: "room" };
    } else {
      const status = inviteStatus(found);
      stage = status === "invited" ? { kind: "lobby" } : status === "expired" ? { kind: "expired" } : { kind: "used" };
    }
  }

  // A stage link of an application with more than one stage: the server's view decides the page (approved R6: no notice or consent
  // before the stage is open). Combined and single-stage links get undefined here and render exactly as before.
  // An erased candidate link has no job here, so it also asks: an erased multi-stage application answers 'withdrawn' (approved R7).
  const stageInfo = found && (job || found.deletedAt) ? await loadStageContext(db, found) : undefined;
  stage = applyStageView(stage, stageInfo, found?.endedReason ?? null);

  // Job and candidate details are only sent to someone holding a valid link.
  const known = stage.kind !== "invalid" && found && job;
  const config: CandidateConfig = {
    token,
    agencyName: cfg?.agencyName ?? "Interviewer",
    logo: cfg?.logo ?? null,
    jobTitle: known ? job.title : "",
    lengthMinutes: known ? Math.round((job.lengthMinutes * found.timeFactor) / 100) : 0,
    timeFactor: known ? found.timeFactor : 100,
    roundCount: known ? job.guide.rounds.length : 0,
    language: known ? job.language : "en-US",
    languageLabel: known ? languageLabel(job.language) : "",
    firstName: known ? (found.name.trim().split(/\s+/)[0] ?? "") : "",
    retentionDays: cfg?.retentionDays ?? 30,
    privacyContact: cfg?.privacyContact ?? null,
    noticeVersion: effectiveNoticeVersion(),
    processors: processors(),
    caps: { ai: caps.ai, serverTts: caps.serverTts, serverStt: caps.serverStt, avatar: caps.avatar },
    // The withdrawn page has no job to show, but it still needs the stage context to pick the multi-stage text.
    ...(stageInfo && (known || stageInfo.view === "withdrawn") ? { stage: stageInfo, retentionCapDays: stagesMaxRetentionDays(cfg?.retentionDays ?? 30) } : {}),
  };
  // The notice version is the server's for this session (approved R9): today's value for a single-stage or legacy link, the '#stages.<rev>'
  // variant for a multi-stage application. The client only passes it back; the routes compare it with their own computation.
  // If it cannot be composed for a stage link, the stage marker is missing and the flow refuses to start (stageVersionOk).
  const sessionNotice = known ? await noticeVersionFor(db, found).catch(() => (stageInfo ? "" : null)) : null;
  if (known && sessionNotice !== null && found.kind !== "meeting") config.noticeVersion = sessionNotice;
  // Recorded: what the candidate agreed to once they joined; before that, what joining now would mean (every AI interview is
  // recorded while the server is ready to record).
  if (known && found.kind === "ai") {
    config.recorded = found.recording ? found.recording === "on" : sessionRecords(found.kind);
    const storage = config.recorded ? recordingProcessor() : null;
    if (storage) config.processors = [...config.processors, storage];
  }
  if (known && found.kind === "meeting" && found.meetingProvider) {
    const label = MEETING_LABELS[found.meetingProvider];
    const ref = found.meetingRef?.trim() ?? "";
    config.meeting = {
      providerLabel: label,
      meetingUrl: /^https:\/\/[^\s]+$/.test(ref) ? ref : null,
      meetingAt: found.meetingAt?.toISOString() ?? null,
      noticeVersion: sessionNotice ?? effectiveMeetingNoticeVersion(),
      needsRecording: found.meetingProvider === "lark" || found.meetingProvider === "zoom",
      state: found.consentDeclinedAt ? "declined" : found.consentAt ? "agreed" : "pending",
    };
    // Only the AI model reads an imported transcript; speech services play no part.
    config.processors = [{ name: label, receives: "the meeting itself and its transcript, under the agency's own account", when: "always" }, ...config.processors.filter((p) => p.when === "always" && !/speech|ElevenLabs|Simli|avatar/i.test(p.name))];
  }

  if (known && (stage.kind === "lobby" || stage.kind === "meeting")) {
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
    const event = await interviewEventForToken(db, token, appUrl() ?? `${h.get("x-forwarded-proto") ?? (/^(localhost|127\.)/.test(host) ? "http" : "https")}://${host}`);
    if (event) config.calendar = { startsAt: event.start.toISOString(), googleUrl: googleCalendarUrl(event), icsUrl: `/i/${token}/calendar` };
    const link = stage.kind === "lobby" && found.kind === "ai" ? await liveLink(db, token) : undefined;
    if (link?.c.timing === "pick") {
      const end = link.c.tokenExpiresAt.getTime() - link.minutes * 60_000;
      config.timing = { kind: "pick", slots: slots(link.c.pickWindows ?? [], link.minutes, Date.now()).filter((t) => t <= end).slice(0, 300), picked: link.c.scheduledAt?.toISOString() ?? null };
    } else if (link?.c.timing === "anytime" && !event) {
      config.timing = { kind: "anytime", expiresAt: link.c.tokenExpiresAt.toISOString(), calendarPath: `/i/${token}/calendar` };
    }
  }

  return (
    <div style={accentStyle(accent)}>
      <CandidateFlow config={config} initialStage={stage} />
    </div>
  );
}
