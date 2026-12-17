import type { Metadata } from "next";
import { cookies } from "next/headers";
import { requestOrigin } from "@/lib/base-url";
import { googleCalendarUrl } from "@/lib/ics";
import { interviewEventForToken, liveLink } from "@/lib/interview-event";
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
import { getDb, type Db } from "@/lib/db";
import { jobs, settings, type Candidate, type Job } from "@/lib/db/schema";
import { appUrl, capabilities } from "@/lib/env";
import { effectiveMeetingNoticeVersion, effectiveNoticeVersion, processors } from "@/lib/processors";
import { touch } from "@/lib/interview/session";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { stagesMaxRetentionDays } from "@/lib/retention";
import { CANDIDATE_COOKIE, candidateFromSession, findByToken, inviteStatus } from "@/lib/invite";
import { offeredSlots } from "./offered-slots";

export const metadata: Metadata = { title: "Interview", referrer: "no-referrer" };

/** The page a link opens before the stage view applies: a meeting consent, the lobby, the room, the closing screen, or why the link no longer works. */
async function linkStage(db: Db, found: Candidate | undefined, job: Job | undefined): Promise<Stage> {
  if (!found || !job) return { kind: "invalid" };
  if (found.kind === "meeting") return found.tokenExpiresAt.getTime() <= Date.now() ? { kind: "expired" } : { kind: "meeting" };
  const fromCookie = await candidateFromSession(db, (await cookies()).get(CANDIDATE_COOKIE)?.value);
  if (fromCookie?.id === found.id) {
    const current = await touch(db, fromCookie, (job.lengthMinutes * fromCookie.timeFactor) / 100);
    return current.status === "completed" ? { kind: "closed", reason: current.endedReason } : { kind: "room" };
  }
  const status = inviteStatus(found);
  return status === "invited" ? { kind: "lobby" } : status === "expired" ? { kind: "expired" } : { kind: "used" };
}

export default async function CandidatePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getDb();
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const caps = capabilities();
  const accent = cfg?.accentColor ?? DEFAULT_ACCENT;

  const found = await findByToken(db, token);
  const jobRow = found && !found.deletedAt ? (await db.select().from(jobs).where(eq(jobs.id, found.jobId)))[0] : undefined;
  const job = found && jobRow ? await loadSessionJob(db, jobRow, found) : undefined;
  const linkView = await linkStage(db, found, job);
  const stageInfo = found && (job || found.deletedAt) ? await loadStageContext(db, found) : undefined;
  const stage = applyStageView(linkView, stageInfo, found?.endedReason ?? null);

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
    ...(stageInfo && (known || stageInfo.view === "withdrawn") ? { stage: stageInfo, retentionCapDays: stagesMaxRetentionDays(cfg?.retentionDays ?? 30) } : {}),
  };
  const sessionNotice = known ? await noticeVersionFor(db, found).catch(() => (stageInfo ? "" : null)) : null;
  if (known && sessionNotice !== null && found.kind !== "meeting") config.noticeVersion = sessionNotice;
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
    config.processors = [{ name: label, receives: "the meeting itself and its transcript, under the agency's own account", when: "always" }, ...config.processors.filter((p) => p.when === "always" && !/speech|ElevenLabs|Simli|avatar/i.test(p.name))];
  }

  if (known && (stage.kind === "lobby" || stage.kind === "meeting")) {
    const calendarPath = `/i/${token}/calendar`;
    const event = await interviewEventForToken(db, token, appUrl() ?? (await requestOrigin()));
    if (event) config.calendar = { startsAt: event.start.toISOString(), googleUrl: googleCalendarUrl(event), icsUrl: calendarPath };
    const link = stage.kind === "lobby" && found.kind === "ai" ? await liveLink(db, token) : undefined;
    if (link?.c.timing === "pick") {
      config.timing = { kind: "pick", slots: offeredSlots(link.c, link.minutes, Date.now()).slice(0, 300), picked: link.c.scheduledAt?.toISOString() ?? null };
    } else if (link?.c.timing === "anytime" && !event) {
      config.timing = { kind: "anytime", expiresAt: link.c.tokenExpiresAt.toISOString(), calendarPath };
    }
  }

  return (
    <div style={accentStyle(accent)}>
      <CandidateFlow config={config} initialStage={stage} />
    </div>
  );
}
