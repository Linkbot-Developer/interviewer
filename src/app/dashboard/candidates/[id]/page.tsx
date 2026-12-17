import { notFound, redirect } from "next/navigation";
import { asc, desc, eq } from "drizzle-orm";
import { AssessmentPanel, type ReportState } from "@/components/review/assessment";
import { deleteCandidate, saveNote, setMeetingRef, trySetReviewerScore } from "@/app/dashboard/actions";
import { trySaveSecondRating } from "@/app/dashboard/review/actions";
import { nextToReview } from "@/components/jobs/review-queue";
import { DecisionControls } from "@/components/review/decision-panel";
import { STAGE_DECISION_WORD, isInterrupted, pickStage, planStages } from "@/components/review/stage-parts";
import { StageDecisionBar } from "@/components/review/stage-decision-bar";
import { LocalTime } from "@/components/review/local-time";
import { NotStartedCard } from "@/components/review/not-started-card";
import { ReopenInterview } from "@/components/review/reopen-interview";
import { DeliveryMetricsSection, IntegritySignals } from "@/components/review/signals";
import { FocusNotice } from "@/components/shell/focus-notice";
import { Transcript } from "@/components/transcript";
import { RecordingPlayer, RecordingReview } from "@/components/review/recording-review";
import { loadRecording, recordingView } from "@/lib/recording/review";
import { Button, LinkButton } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field, Help } from "@/components/ui/field";
import { Note } from "@/components/ui/note";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Disclosure, Sheet } from "@/components/ui/sheet";
import { StageTrack, stageTrack } from "@/components/ui/stage-track";
import { StatusChip } from "@/components/ui/status-chip";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { auditLog, candidates, integrityEvents, jobs, settings, turns } from "@/lib/db/schema";
import { formatClock, formatDate, formatDay } from "@/lib/format";
import { inviteStatus } from "@/lib/invite";
import { TRANSCRIPT_SOURCES } from "@/lib/meetings/transcripts";
import { llmBackend } from "@/lib/env";
import { REPORT_CLAIM_MS, REPORT_ERRORS } from "@/lib/report/generate";
import { deliveryMetrics } from "@/lib/report/metrics";
import { REPORT_HEADER } from "@/lib/report/schema";
import { getReviewView } from "@/lib/review/view";
import { stageMeetingPlatformLine } from "@/components/candidate/wording";
import { getApplicationView } from "@/lib/stages/api";
import { loadStageReview } from "@/lib/stages/rollup";
import { MeetingTranscript } from "./meeting-transcript";
import { endedText, pageNotes } from "./notes";
import { ActivityList, NotAskedQuestions, ReviewDetails, Title } from "./side-sections";
import { StageList } from "./stage-list";

export const metadata = { title: "Candidate review" };
export const maxDuration = 300;

export default async function ReviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ noted?: string; stage?: string; ai?: string }> }) {
  const sp = await searchParams;
  const notedAt = Number(sp.noted) || 0;
  const aiOpen = sp.ai === "1";
  const who = await requireRecruiter();
  const { id } = await params;
  const db = await getDb();
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, id));
  if (!candidate) notFound();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, candidate.jobId));
  if (!job) notFound();

  const back = { href: `/dashboard/jobs/${job.id}`, label: job.title };
  const viewer = { email: who.email, userId: who.userId ?? null };
  const app = await getApplicationView(db, candidate.applicationId ?? candidate.id, viewer);
  const planLength = app ? app.stageCount ?? app.stages.length : 0;
  const multi = planLength > 1;

  if (candidate.deletedAt) {
    const tv = multi ? await getReviewView(db, id, viewer).catch(() => null) : null;
    const multiText = multi && tv !== null && !tv.canSecondRate;
    return (
      <PageShell width="narrow">
        <PageHeader title="Candidate data deleted" back={back} />
        <p className="text-body text-ink-2">
          {multiText
            ? `The transcripts, scores, flags, notes, personal details and adjustment settings of every stage were deleted on ${formatDate(candidate.deletedAt)}. Kept: that the invite existed (when it was created, its status and link expiry, and the stage sessions that were created with the status of each), the interview type of each stage, the decisions and cancellations with their dates and who made them, and audit entries under a pseudonym. Not kept: the stage titles or plan, and the dates and times of the stages.`
            : `The transcript, scores, flags, notes, personal details and adjustment settings were deleted on ${formatDate(candidate.deletedAt)}. Kept: that the invite existed (status and dates), the interview type, the decision and who made it, and audit entries under a pseudonym.`}
        </p>
      </PageShell>
    );
  }

  await audit(db, { actor: who.email, action: "candidate_viewed", candidateId: id, jobId: job.id });
  const [history, flags, trail, view, [cfg], next] = await Promise.all([
    db.select().from(turns).where(eq(turns.candidateId, id)).orderBy(asc(turns.seq)),
    db.select().from(integrityEvents).where(eq(integrityEvents.candidateId, id)).orderBy(asc(integrityEvents.tMs)),
    db.select().from(auditLog).where(eq(auditLog.candidateId, id)).orderBy(desc(auditLog.createdAt)).limit(25),
    getReviewView(db, id, viewer, { withAi: aiOpen }),
    db.select({ agencyName: settings.agencyName, transcriptProviders: settings.transcriptProviders, calendarProvider: settings.calendarProvider }).from(settings).where(eq(settings.id, 1)),
    nextToReview(id),
  ]);
  if (!view) notFound();
  const picked = pickStage(app, sp.stage, id, view.canSecondRate);
  if (picked && picked.candidateId !== id) redirect(`/dashboard/candidates/${picked.candidateId}`);
  const here = multi && !view.canSecondRate ? app!.stages.find((s) => s.candidateId === id) ?? null : null;
  const earlier = here ? app!.stages.filter((s) => s.n < here.n) : [];
  const upcoming = app ? planStages(app.stages, planLength) : [];
  const later = here ? upcoming.filter((s) => s.n > here.n) : [];
  const nextStage = here ? later.find((s) => s.n === here.n + 1) ?? null : null;
  const nextForSheet = nextStage ? { candidateId: nextStage.candidateId ?? "", n: nextStage.n, total: planLength, title: nextStage.title, kind: nextStage.candidateId ? nextStage.kind : undefined, window: nextStage.dateWindow } : null;
  const canInvite = Boolean(cfg?.calendarProvider);
  const hasMeeting = Boolean(app?.stages.some((st) => st.kind === "meeting"));
  const interruptedText = here && isInterrupted(candidate.endedReason) ? endedText(candidate.endedReason!) : null;

  const review = await loadStageReview(db, job, candidate, history);
  const roundTitle = new Map(review.roundTitles);
  const turnBySeq = new Map(history.map((t) => [t.seq, t]));
  const status = inviteStatus(candidate);
  const completed = candidate.status === "completed";
  const nothingYet = !completed && history.length === 0;
  const meeting = candidate.kind === "meeting";
  const canReopen = !meeting && candidate.status !== "invited" && !candidate.state?.done && candidate.endedReason !== "completed" && !candidate.decision;
  const claimLive = candidate.reportStatus === "pending" && candidate.reportRequestedAt !== null && Date.now() - candidate.reportRequestedAt.getTime() < REPORT_CLAIM_MS;
  const report: ReportState =
    candidate.reportStatus === "failed"
      ? { state: "failed", reason: REPORT_ERRORS[candidate.reportError ?? "failed"] ?? REPORT_ERRORS.failed }
      : claimLive
        ? { state: "pending" }
        : view.hasReport
          ? { state: "ready" }
          : { state: "none" };
  const meetingEnabled = Boolean(candidate.meetingProvider && (cfg?.transcriptProviders ?? []).includes(candidate.meetingProvider));
  const blind = view.canSecondRate;
  const aiShown = aiOpen && !blind && view.aiVisible && view.overall !== undefined;
  const myScore = new Map(view.myRatings.map((r) => [r.competencyId, r.score]));
  const byId = new Map(view.competencies.map((c) => [c.id, c]));
  const names = new Map(review.competencies.map((c) => [c.id, c.name]));
  const evidence = aiShown ? view.competencies.flatMap((c) => c.quotes.filter((q) => q.verified && q.turnSeq !== null).map((q) => ({ seq: q.turnSeq!, quote: q.quote }))) : [];
  const delivery = completed && !meeting ? deliveryMetrics(history.filter((t) => t.role === "candidate")) : null;
  const skipped = candidate.state?.skipped ?? [];
  const recorded = !meeting && candidate.recording === "on";
  const recording = recorded ? await recordingView(db, id, blind) : null;

  const [topNote, ...otherNotes] = pageNotes({
    candidate,
    blind,
    fallbackTurns: candidate.state?.fallbackTurns ?? 0,
    interviewerTurns: history.filter((t) => t.role === "interviewer").length,
    modelOn: llmBackend() !== "none",
    missingRecording: completed && recorded && !recording ? await loadRecording(db, id) : null,
    missed: here?.state === "missed",
  });

  const assessment = completed && (
    <AssessmentPanel
      candidateId={id}
      view={view}
      blind={blind}
      open={aiShown}
      report={report}
      rows={review.competencies.map((c) => {
        const v = aiShown ? byId.get(c.id) : undefined;
        return {
          id: c.id,
          name: c.name,
          weight: c.weight,
          roundTitle: c.roundTitle,
          quotesWithheld: view.quotesWithheld || !aiShown,
          quotes: (v?.quotes ?? []).map((q) => {
            const turn = q.turnSeq !== null ? turnBySeq.get(q.turnSeq) : undefined;
            return { text: q.quote, verified: q.verified && Boolean(turn), turnSeq: q.turnSeq, round: turn ? roundTitle.get(turn.roundId) ?? "Interview" : "Interview", time: turn ? formatClock(turn.tMs) : "" };
          }),
          ...(v?.ai ? { ai: v.ai } : {}),
          yourScore: myScore.get(c.id) ?? null,
          action: blind ? trySaveSecondRating.bind(null, id, c.id) : trySetReviewerScore.bind(null, id, c.id),
        };
      })}
    />
  );

  const secondary = (
    <>
    {here && <StageList here={here} earlier={earlier} later={later} name={candidate.name} rejected={app!.status === "rejected"} nothingYet={nothingYet} next={nextForSheet} canInvite={canInvite} />}

    <Sheet>
      {!meeting && !nothingYet && <IntegritySignals flags={flags} />}
      {delivery && <DeliveryMetricsSection metrics={delivery} />}
      {skipped.length > 0 && <NotAskedQuestions skipped={skipped} roundTitle={roundTitle} />}
      {!blind && !nothingYet && (
        <Disclosure summary={<Title id="note-title">Notes</Title>} meta={candidate.note ? "Saved" : undefined} defaultOpen={notedAt > 0}>
          <form action={saveNote.bind(null, id)} className="space-y-3">
            <Field as="textarea" id="note" name="note" label="Note" rows={5} maxLength={5000} defaultValue={candidate.note ?? ""} help="Your reasoning, follow-ups, things to check." />
            <Button>Save note</Button>
            {notedAt > 0 && (
              <FocusNotice key={notedAt} className="text-body font-medium text-ok">
                Note saved at <LocalTime ms={notedAt} />.
              </FocusNotice>
            )}
          </form>
        </Disclosure>
      )}
      {!blind && (
        <Disclosure summary={<Title id="activity">Activity</Title>} meta={String(trail.length)}>
          <ActivityList trail={trail} names={names} />
        </Disclosure>
      )}
      <ReviewDetails candidate={candidate} meeting={meeting} roundsCovered={review.roundsCovered} roundCount={review.roundCount} notes={otherNotes} />
      <Disclosure summary={<Title id="data">Data and deletion</Title>}>
        <p className="text-body text-ink-2">
          {candidate.purgeAfter
            ? `The transcript, scores, flags, notes, personal details and adjustment settings are scheduled for automatic deletion on ${formatDay(candidate.purgeAfter)}. The invite record, the decision and audit entries (under a pseudonym) are kept.`
            : "No deletion date set yet."}{" "}
          {recorded
            ? "This interview was recorded (the candidate's camera when they had one, their voice and the interviewer's voice). The recording is deleted with the transcript."
            : "This tool stores no video or audio."}
        </p>
        <p className="mt-3">
          <a className="ui-btn ui-btn-sm" href={`/api/candidates/${id}/export`} download>Download this candidate&apos;s data</a>
        </p>
        <Help>A JSON file with the transcript, assessment, signals and your review, for when a candidate asks for a copy.</Help>
        {canReopen && (
          <div className="mt-4">
            <p className="text-body text-ink-2">Interview cut short by a technical problem? Reopen it and send the candidate a new link. Their answers so far are kept.</p>
            <div className="mt-2"><ReopenInterview candidateId={id} /></div>
          </div>
        )}
        <form action={deleteCandidate.bind(null, id)} className="mt-4">
          <ConfirmAction
            label="Delete candidate data"
            confirmLabel="Delete transcript, scores and details"
            question="Delete this candidate's data?"
            consequence={
              multi && !view.canSecondRate
                ? `This deletes the transcripts, scores, flags, notes, personal details and adjustment settings from every stage of this candidate's application. It cancels calendar invitations for the stages. It keeps a record that the invite existed (when it was created, its status and link expiry, and the stage sessions that were created with the status of each), the type of each interview, the decisions and cancellations with their dates and who made them, and audit entries under a pseudonym. It does not keep the stage titles or plan, or the dates and times of the stages. This cannot be undone.${hasMeeting ? ` ${stageMeetingPlatformLine({ agency: cfg?.agencyName || "the agency", days: 0, contact: null })}` : ""}`
                : `This deletes the transcript, scores, flags, notes, personal details and adjustment settings. It keeps a record that the invite existed (status and dates), the type of interview, the decision and who made it, and audit entries under a pseudonym. This cannot be undone.${recorded ? " The interview recording is deleted with the transcript." : ""}`
            }
          />
        </form>
      </Disclosure>
    </Sheet>
    </>
  );

  return (
    <PageShell>
      {!blind && !nothingYet && (
        <a href="#decision" className="text-body sr-only rounded-control bg-sheet px-4 py-3 font-medium focus:not-sr-only focus:underline">
          Skip to the decision
        </a>
      )}
      <PageHeader
        title={<span className="break-words [overflow-wrap:anywhere]">{candidate.name}</span>}
        back={back}
        action={
          next.nextId ? (
            <LinkButton href={`/dashboard/candidates/${next.nextId}`} variant="quiet" icon="next">
              Next to review <span className="num text-ink-3">({next.left} left)</span>
            </LinkButton>
          ) : undefined
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {completed ? (blind ? null : here ? (here.decision ? <span>{STAGE_DECISION_WORD[here.decision]}</span> : <StatusChip status="no_decision" />) : <StatusChip status={candidate.decision ?? "no_decision"} />) : <StatusChip status={status} />}
            {completed && (
              <span>
                Completed <span className="num">{formatDate(candidate.completedAt)}</span>
              </span>
            )}
            <span className="break-all">{candidate.email}</span>
          </span>
        }
      />
      {here && (
        <div className="-mt-4">
          <StageTrack {...stageTrack(upcoming)} />
        </div>
      )}
      {!nothingYet && <p className="text-caption -mt-4 text-ink-3" role="note">{REPORT_HEADER}</p>}

      {topNote && (
        <Note tier={topNote.tier} title={topNote.title} role={topNote.role}>
          {topNote.body}
        </Note>
      )}

      {nothingYet && (
        <NotStartedCard state={status === "completed" ? "invited" : status} meeting={meeting} madeAt={candidate.linkIssuedAt ?? candidate.createdAt} expiresAt={candidate.tokenExpiresAt} candidateId={id} edit={(status === "invited" || status === "expired") && !candidate.startedAt && !candidate.cancelledAt ? { name: candidate.name, email: candidate.email } : undefined} />
      )}

      {meeting && candidate.meetingProvider && (
        <MeetingTranscript
          candidateId={id}
          candidate={candidate}
          provider={candidate.meetingProvider}
          meetingEnabled={meetingEnabled}
          linkForm={
            <form action={setMeetingRef.bind(null, id)} className="space-y-4">
              <Field id="meeting-ref" name="meetingRef" label="Join link (shown to the candidate)" defaultValue={candidate.meetingRef ?? ""} maxLength={2000} placeholder="https://…" />
              <Field
                id="transcript-ref"
                name="transcriptRef"
                label="Transcript source, if different (optional)"
                defaultValue={candidate.transcriptRef ?? ""}
                maxLength={2000}
                placeholder={TRANSCRIPT_SOURCES[candidate.meetingProvider].refHint}
                help="For Lark, the Minutes link; for a recurring Zoom room, the meeting UUID. Never shown to the candidate."
              />
              <Button>Save</Button>
            </form>
          }
        />
      )}

      <RecordingReview recording={recording} lang={job.language}>
        <div className={!recording && nothingYet ? "flex flex-col gap-8" : recording && !recording.audioOnly ? "ui-main-aside ui-main-aside-media" : "ui-main-aside"}>
          {recording && (
            <div className="ui-sticky min-w-0 min-[80rem]:col-start-2 min-[80rem]:row-start-1">
              <RecordingPlayer />
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-8 min-[80rem]:col-start-1 min-[80rem]:row-start-1">
            {!nothingYet && (
              <Sheet labelledBy="transcript">
                <h2 id="transcript" className="text-title3 mb-3 scroll-mt-4">Transcript</h2>
                {history.length === 0 ? (
                  <p className="text-body text-ink-3">Nothing was said yet.</p>
                ) : (
                  <Transcript
                    interviewerLabel={meeting ? "Interviewer" : "AI interviewer"}
                    candidateName={candidate.name}
                    lang={job.language}
                    defaultSource={candidate.mode === "text" ? "text" : "voice"}
                    evidence={evidence}
                    lines={history.map((t) => ({ seq: t.seq, role: t.role, text: t.text, tMs: t.tMs, round: roundTitle.get(t.roundId) ?? "Interview", source: t.source }))}
                  />
                )}
              </Sheet>
            )}
            {assessment}
            {(recording || nothingYet) && secondary}
          </div>
          {!recording && !nothingYet && <div className="flex min-w-0 flex-col gap-8 min-[80rem]:col-start-2 min-[80rem]:row-start-1">{secondary}</div>}
        </div>
      </RecordingReview>

      {nothingYet ? null : !blind && here ? (
        <StageDecisionBar
          candidateId={id}
          name={candidate.name}
          isFinal={here.isFinal}
          decision={here.decision}
          canDecide={completed}
          laterStages={later.filter((st) => st.state !== "cancelled").length}
          next={nextForSheet}
          canInvite={canInvite}
          interrupted={interruptedText}
        />
      ) : (
        !blind && <DecisionControls candidateId={id} decision={candidate.decision} setBy={candidate.decisionBy} setOn={formatDate(candidate.decisionAt)} me={who.email} canDecide={completed} />
      )}
    </PageShell>
  );
}
