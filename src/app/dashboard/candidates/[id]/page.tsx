import { notFound, redirect } from "next/navigation";
import { asc, desc, eq } from "drizzle-orm";
import type { ReactNode } from "react";
import { RegenerateScorecard } from "@/components/review/regenerate-scorecard";
import { deleteCandidate, saveNote, setMeetingRef, trySetReviewerScore } from "@/app/dashboard/actions";
import { trySaveSecondRating } from "@/app/dashboard/review/actions";
import { TranscriptImport } from "@/components/meetings";
import { nextToReview } from "@/components/jobs/review-queue";
import { auditActor, auditDetail, auditLabel, competencyOf, groupActivity } from "@/components/review/audit-labels";
import { DecisionControls } from "@/components/review/decision-panel";
import { SendLinkButton } from "@/components/review/next-link-sheet";
import { STAGE_DECISION_WORD, isInterrupted, pickStage, planStages } from "@/components/review/stage-parts";
import { StageDecisionBar } from "@/components/review/stage-decision-bar";
import { EvidenceLegend } from "@/components/review/evidence-quote";
import { ImportSteps } from "@/components/review/import-steps";
import { LocalTime } from "@/components/review/local-time";
import { NotStartedCard } from "@/components/review/not-started-card";
import { ReopenInterview } from "@/components/review/reopen-interview";
import { ScoreRow } from "@/components/review/score-row";
import { DeliveryMetricsSection, IntegritySignals } from "@/components/review/signals";
import { FocusNotice } from "@/components/shell/focus-notice";
import { Transcript } from "@/components/transcript";
import { RecordingReview } from "@/components/review/recording-review";
import { recordingView } from "@/lib/recording/review";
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
import { MEETING_LABELS } from "@/lib/meetings/import";
import { TRANSCRIPT_SOURCES } from "@/lib/meetings/transcripts";
import { REPORT_ERRORS } from "@/lib/report/generate";
import { deliveryMetrics } from "@/lib/report/metrics";
import { BAND_LABELS, REPORT_HEADER } from "@/lib/report/schema";
import { getReviewView } from "@/lib/review/view";
import { stageMeetingPlatformLine } from "@/components/candidate/wording";
import { getApplicationView } from "@/lib/stages/api";
import { loadStageReview } from "@/lib/stages/rollup";

export const metadata = { title: "Candidate review" };

const ENDED = {
  completed: "The interview ran to its end.",
  candidate_ended: "The candidate ended the interview early.",
  connection_lost: "The connection was lost for more than 2 minutes, so the interview was closed. This is a technical event, not a judgement of the candidate. You can reopen the interview so they can continue.",
  time_limit: "The interview ran well past its planned length and was closed automatically.",
  transcript_imported: "A person ran this interview on a meeting platform. The transcript was imported with the candidate's agreement; the scorecard reads only the chosen candidate speaker's words.",
} as const;

const SKIP_WHY = {
  short_on_time: "The round ended before this question was asked.",
  total_time: "The interview reached its total time before this question was asked.",
} as const;
const SKIP_WHY_FALLBACK = "This question was not asked.";

/** A label inside a disclosure summary keeps an id, so in-page anchors and tests can still find the part. */
const Title = ({ id, children }: { id: string; children: ReactNode }) => <span id={id}>{children}</span>;

type PageNote = { key: string; tier: "info" | "attention" | "problem"; title?: string; role?: "status" | "alert"; body: string };

export default async function ReviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ noted?: string; stage?: string }> }) {
  const sp = await searchParams;
  const notedAt = Number(sp.noted) || 0;
  const who = await requireRecruiter();
  const { id } = await params;
  const db = await getDb();
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, id));
  if (!candidate) notFound();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, candidate.jobId));
  if (!job) notFound();

  const back = { href: `/dashboard/jobs/${job.id}`, label: job.title };
  const viewer = { email: who.email, userId: who.userId ?? null };
  // The application this session belongs to. Until sessions carry an application id, a session is its own application.
  const applicationId = (candidate as { applicationId?: string | null }).applicationId ?? candidate.id;
  const app = await getApplicationView(db, applicationId, viewer);
  const planLength = app ? app.stageCount ?? app.stages.length : 0; // the plan, not just the stages that have a session (a gated application has only stage 1 until Advance)
  const multi = planLength > 1;

  if (candidate.deletedAt) {
    // Wording that names stages is never shown to a blind second rater; when the loader cannot say, use the generic text.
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
    // The only way this page gets AI numbers: the loader decides what this person may see.
    getReviewView(db, id, viewer),
    db.select({ agencyName: settings.agencyName, transcriptProviders: settings.transcriptProviders, calendarProvider: settings.calendarProvider }).from(settings).where(eq(settings.id, 1)),
    nextToReview(id),
  ]);
  if (!view) notFound();
  // ?stage=N opens another stage of this application only if the loader listed it for this viewer (never a blind rater, never a locked or later stage).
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
  const interruptedText = here && isInterrupted(candidate.endedReason) ? ENDED[candidate.endedReason as keyof typeof ENDED] : null;

  const review = await loadStageReview(db, job, candidate, history);
  const competencies = review.competencies;
  const roundTitle = new Map(review.roundTitles);
  const turnBySeq = new Map(history.map((t) => [t.seq, t]));
  const roundsCovered = review.roundsCovered;
  const status = inviteStatus(candidate);
  const completed = candidate.status === "completed";
  // Nothing has been said and nothing is imported: there is nothing to read, score or decide yet, so none of that is shown.
  const nothingYet = !completed && history.length === 0;
  const meeting = candidate.kind === "meeting";
  const fallbackTurns = candidate.state?.fallbackTurns ?? 0;
  const interviewerTurns = history.filter((t) => t.role === "interviewer").length;
  const canReopen = !meeting && candidate.status !== "invited" && !candidate.state?.done && candidate.endedReason !== "completed" && !candidate.decision;
  const reportFailed = candidate.reportStatus === "failed";
  const meetingEnabled = Boolean(candidate.meetingProvider && (cfg?.transcriptProviders ?? []).includes(candidate.meetingProvider));
  // A blind second rating: this person sees neither the first rating, the decision, the note nor the activity.
  // Deliberately narrower than view.quotesWithheld: that stays true after this person has saved their second rating (so the quotes stay out),
  // while `blind` is only true while a second rating can still be given.
  const blind = view.canSecondRate;
  const myScore = new Map(view.myRatings.map((r) => [r.competencyId, r.score]));
  const scoreAction = (competencyId: string) => (blind ? trySaveSecondRating.bind(null, id, competencyId) : trySetReviewerScore.bind(null, id, competencyId));
  const byId = new Map(view.competencies.map((c) => [c.id, c]));
  const names = new Map(competencies.map((c) => [c.id, c.name]));
  const evidence = view.competencies.flatMap((c) => c.quotes.filter((q) => q.verified && q.turnSeq !== null).map((q) => ({ seq: q.turnSeq!, quote: q.quote })));
  const delivery = view.hasReport && !meeting ? deliveryMetrics(history.filter((t) => t.role === "candidate")) : null;
  const skipped = candidate.state?.skipped ?? [];
  const adjusted = candidate.timeFactor > 100 || candidate.allowText;
  // A recorded interview: the player sits beside the transcript. A blind second rater gets sound and captions only.
  const recorded = !meeting && candidate.recording === "on";
  const recording = recorded ? await recordingView(db, id, blind) : null;
  const transcriptProps = {
    interviewerLabel: meeting ? "Interviewer" : "AI interviewer",
    candidateName: candidate.name,
    lang: job.language,
    defaultSource: candidate.mode === "text" ? ("text" as const) : ("voice" as const),
    evidence,
    lines: history.map((t) => ({ seq: t.seq, role: t.role, text: t.text, tMs: t.tMs, round: roundTitle.get(t.roundId) ?? "Interview", source: t.source })),
  };
  const transcriptView = recording ? <RecordingReview recording={recording} transcript={transcriptProps} /> : <Transcript {...transcriptProps} />;

  // One note at a time, the most important first; the rest are listed under Details instead of stacking up.
  const notes: PageNote[] = [];
  if (blind) notes.push({ key: "blind", tier: "info", title: "Second rating.", body: "You are giving an independent second rating. You do not see the first rating, the decision, the note, the AI's scores or the AI's quotes. Read the transcript below and rate from what the candidate said." });
  if (completed && reportFailed)
    notes.push({
      key: "failed",
      tier: "problem",
      title: "The scorecard could not be generated.",
      body: `${REPORT_ERRORS[candidate.reportError ?? "failed"] ?? REPORT_ERRORS.failed} ${view.hasReport ? "The scorecard below is the last one that was generated successfully." : "The transcript below is complete and can be reviewed without it."}`,
    });
  if (completed && !view.hasReport && !reportFailed) notes.push({ key: "pending", tier: "info", role: "status", body: "The scorecard is being prepared. This can take a few minutes. Reload the page to check." });
  if (candidate.status === "started") notes.push({ key: "started", tier: "info", role: "status", body: "This interview is still in progress. The scorecard appears after it finishes." });
  if (candidate.status === "invited" && candidate.reopenedCount > 0)
    notes.push({ key: "reopened", tier: "info", body: "This interview was reopened. The candidate can continue from where they stopped with the new link; the scorecard is prepared when they finish." });
  if (completed && candidate.endedReason && candidate.endedReason !== "completed") notes.push({ key: "ended", tier: "info", body: ENDED[candidate.endedReason as keyof typeof ENDED] });
  if (completed && view.hasReport && view.heuristic) notes.push({ key: "heuristic", tier: "attention", title: "Demo scoring.", body: "No AI model produced this scorecard; the numbers come from a simple heuristic over answer length and detail. Do not rely on them." });
  if (fallbackTurns > 0 && view.hasReport && !view.heuristic)
    notes.push({
      key: "fallback",
      tier: "attention",
      body: `The AI model was unavailable for ${fallbackTurns} of ${interviewerTurns} interviewer turns, so scripted questions were asked instead. Those turns did not adapt to the candidate's answers. Take that into account, or reopen the interview.`,
    });
  if (here?.state === "missed") notes.push({ key: "missed", tier: "attention", body: "The candidate did not open this stage's link before it closed. You can reschedule it from the pipeline." });
  const [topNote, ...otherNotes] = notes;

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
        <NotStartedCard state={status === "completed" ? "invited" : status} meeting={meeting} madeAt={candidate.linkIssuedAt ?? candidate.createdAt} expiresAt={candidate.tokenExpiresAt} candidateId={id} />
      )}

      {meeting && candidate.meetingProvider && (
        <Sheet labelledBy="meeting">
          <h2 id="meeting" className="text-title3 mb-2">Meeting transcript</h2>
          <ImportSteps
            steps={[
              {
                title: "Before the meeting",
                state: candidate.consentDeclinedAt ? "blocked" : candidate.consentAt && candidate.meetingRef ? "done" : "current",
                stateLabel: candidate.consentDeclinedAt ? "Declined" : !candidate.consentAt ? "Waiting for candidate" : candidate.meetingRef ? "Ready" : "Add the join link",
                children: (
                  <div className="space-y-4">
                    <p className="text-body text-ink-2">
                      {candidate.consentDeclinedAt
                        ? `The candidate declined transcript processing on ${formatDate(candidate.consentDeclinedAt)}. Nothing can be imported. Assess the interview without a scorecard.`
                        : candidate.consentAt
                          ? `The candidate agreed to transcript processing on ${formatDate(candidate.consentAt)} (notice ${candidate.noticeVersion}).`
                          : "The candidate has not agreed yet. They are asked on their interview link before the meeting. Nothing can be imported until they agree."}
                    </p>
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
                  </div>
                ),
              },
              {
                title: "Get the transcript",
                state: candidate.transcriptImportedAt ? "done" : candidate.consentDeclinedAt || !candidate.consentAt || !meetingEnabled || candidate.decision ? "blocked" : "current",
                stateLabel: candidate.transcriptImportedAt ? "Imported" : candidate.consentDeclinedAt ? "Not possible (declined)" : !candidate.consentAt ? "After agreement" : !meetingEnabled ? "Switched off" : candidate.decision ? "Not possible now (a decision is recorded, no transcript)" : "To do",
                children:
                  meetingEnabled && candidate.consentAt && !candidate.consentDeclinedAt && !candidate.decision ? (
                    <>
                      {candidate.transcriptImportedAt && (
                        <p className="text-body mb-3 text-ink-2">Transcript imported {formatDate(candidate.transcriptImportedAt)} ({candidate.transcriptSource === "file" ? "uploaded file" : MEETING_LABELS[candidate.meetingProvider]}). Importing again replaces the transcript and the scorecard.</p>
                      )}
                      <TranscriptImport
                        candidateId={id}
                        platformLabel={MEETING_LABELS[candidate.meetingProvider]}
                        platformConnected={TRANSCRIPT_SOURCES[candidate.meetingProvider].missing().length === 0}
                        hasRef={Boolean(candidate.transcriptRef || candidate.meetingRef)}
                      />
                    </>
                  ) : (
                    <p className="text-body text-ink-2">
                      {!meetingEnabled
                        ? `Transcript import for ${MEETING_LABELS[candidate.meetingProvider]} is switched off in Settings.`
                        : candidate.consentDeclinedAt || !candidate.consentAt
                          ? "Nothing can be imported until the candidate agrees."
                          : "A decision has been recorded, so a transcript can no longer be imported or replaced."}
                    </p>
                  ),
              },
            ]}
          />
        </Sheet>
      )}

      <div className="ui-main-aside">
        <div className="ui-sticky min-w-0 min-[80rem]:col-start-2 min-[80rem]:row-start-1">
      {completed && (
        <Sheet labelledBy="scorecard">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h2 id="scorecard" className="text-title3 scroll-mt-4">{blind ? "Scorecard, second rating" : "Scorecard"}</h2>
            <RegenerateScorecard candidateId={id} label={reportFailed ? "Try again" : view.hasReport ? "Regenerate" : "Generate scorecard"} />
          </div>

          {view.hasReport && (
            <div className="text-caption space-y-1 text-ink-3">
              {!view.aiVisible && !blind && <p>Score each competency from the evidence below. The AI scores are hidden in this job.</p>}
              {!view.quotesWithheld && <EvidenceLegend />}
            </div>
          )}

          {view.hasReport && (
            <ul className="ui-divide mt-2">
              {competencies.map((c) => {
                const v = byId.get(c.id);
                return (
                  <ScoreRow
                    key={c.id}
                    id={c.id}
                    name={c.name}
                    weight={c.weight}
                    roundTitle={c.roundTitle}
                    quotesWithheld={view.quotesWithheld}
                    quotes={(v?.quotes ?? []).map((q) => {
                      const turn = q.turnSeq !== null ? turnBySeq.get(q.turnSeq) : undefined;
                      return { text: q.quote, verified: q.verified && Boolean(turn), turnSeq: q.turnSeq, round: turn ? roundTitle.get(turn.roundId) ?? "Interview" : "Interview", time: turn ? formatClock(turn.tMs) : "" };
                    })}
                    rationale={view.aiVisible ? v?.rationale : undefined}
                    yourScore={myScore.get(c.id) ?? null}
                    aiFigure={view.aiVisible ? v?.aiScore ?? null : undefined}
                    aiScore={view.aiVisible ? "always" : "hidden"}
                    action={scoreAction(c.id)}
                  />
                );
              })}
            </ul>
          )}

          {view.aiVisible && view.band && (
            <Disclosure summary="AI-prepared summary" meta={BAND_LABELS[view.band].label}>
              <p className="text-caption font-semibold tracking-wide text-ink-3 uppercase">Overall evidence summary</p>
              <p className="text-callout mt-1">{BAND_LABELS[view.band].label}</p>
              <p className="text-body text-ink-2">
                {BAND_LABELS[view.band].hint}{" "}
                {view.weightedScore != null && view.coverage !== undefined && <span className="num">Weighted score {view.weightedScore.toFixed(2)} of 5 across {Math.round(view.coverage * 100)}% of the rubric weight.</span>}
              </p>
              <p className="text-caption mt-2 text-ink-3">Calculated from the competency scores below and the guide&apos;s weights. Delivery metrics and integrity flags are not part of it.</p>
              {view.summary && <p className="text-body mt-3">{view.summary}</p>}
              {((view.strengths?.length ?? 0) > 0 || (view.gaps?.length ?? 0) > 0) && (
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  {([["Strengths", view.strengths], ["Gaps", view.gaps]] as const).map(([title, list]) => (
                    <div key={title}>
                      <h3 className="text-callout">{title}</h3>
                      {list?.length ? <ul className="text-body mt-1 list-disc space-y-1 pl-6">{list.map((s) => <li key={s}>{s}</li>)}</ul> : <p className="text-body mt-1 text-ink-3">None noted.</p>}
                    </div>
                  ))}
                </div>
              )}
            </Disclosure>
          )}
        </Sheet>
      )}
        </div>
        <div className="flex min-w-0 flex-col gap-8 min-[80rem]:col-start-1 min-[80rem]:row-start-1">

      {here && (earlier.length > 0 || later.length > 0) && (
        <Sheet>
          {earlier.length > 0 && (
            <Disclosure summary={<span id="earlier-stages">Earlier stages</span>} meta={String(earlier.length)}>
              <ul className="ui-divide">
                {earlier.map((st) => (
                  <li key={st.n} className="py-3">
                    <p className="text-callout">Stage {st.n}: {st.title} <span className="text-caption text-ink-3">· {st.kind === "meeting" ? "Meeting" : "AI interview"}</span></p>
                    {st.decision !== undefined ? (
                      <p className="text-body text-ink-2">
                        {STAGE_DECISION_WORD[st.decision]}.{" "}
                        <a className="underline underline-offset-2 hover:text-ink" href={`/dashboard/candidates/${st.candidateId}`}>Open Stage {st.n}</a>
                      </p>
                    ) : (
                      <p className="text-body text-ink-2">
                        Decision and ratings show after you rate this stage.
                        <span className="text-caption block text-ink-3">This keeps Stage {st.n} from colouring your scores for Stage {here.n}.</span>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
          {later.length > 0 && (
            <ul className="text-body space-y-2 py-3 text-ink-2">
              {later.map((st) => (
                <li key={st.n}>
                  Stage {st.n}: {st.title} · {st.state === "cancelled" || app!.status === "rejected" ? "will not happen" : st.n === here.n + 1 && here.decision === "proceed" ? "advanced to" : nothingYet ? `not unlocked. It opens after Stage ${here.n} is finished and you advance ${candidate.name}.` : `not unlocked. It unlocks when you advance ${candidate.name}.`}
                  {st.n === here.n + 1 && here.decision === "proceed" && st.linkState === "unsent" && st.candidateId && nextForSheet && (
                    <> <SendLinkButton name={candidate.name} next={nextForSheet} canInvite={canInvite} /></>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Sheet>
      )}

      {nothingYet ? null : blind ? (
      <Sheet labelledBy="transcript">
        <h2 id="transcript" className="text-title3 mb-3 scroll-mt-4">Transcript</h2>
        {history.length === 0 ? <p className="text-body text-ink-3">Nothing was said yet.</p> : transcriptView}
      </Sheet>
      ) : (
      <Sheet>
        <Disclosure summary={<Title id="transcript">{recording ? "Recording and transcript" : "Transcript"}</Title>} meta={history.length ? `${history.length} turns` : undefined}>
        {history.length === 0 ? <p className="text-body text-ink-3">Nothing was said yet.</p> : transcriptView}
        </Disclosure>
      </Sheet>
      )}

      <Sheet>
        {!meeting && !nothingYet && <IntegritySignals flags={flags} />}
        {delivery && !meeting && <DeliveryMetricsSection metrics={delivery} />}
        {skipped.length > 0 && (
          <Disclosure summary={<Title id="not-asked">Questions not asked</Title>} meta={String(skipped.length)}>
            <ul className="text-body space-y-3">
              {skipped.map((s, i) => (
                <li key={i}>
                  <span className="font-medium">{s.question}</span>
                  {s.mustAsk && <span className="text-caption ml-2 text-ink-2">Must-ask</span>}
                  <span className="text-caption block text-ink-2">{SKIP_WHY[s.reason as keyof typeof SKIP_WHY] ?? SKIP_WHY_FALLBACK} {roundTitle.get(s.roundId) ?? ""}</span>
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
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
            <ul className="text-body space-y-3">
              {groupActivity(trail).map(({ entry: a, count }) => {
                const target = a.action === "reviewer_score_set" || a.action === "second_rating_saved" ? names.get(competencyOf(a.detail) ?? "") : undefined;
                const detail = auditDetail(a.action, a.detail);
                return (
                  <li key={a.id}>
                    <span className="font-medium">{auditLabel(a.action)}{target ? `: ${target}` : ""}</span>
                    {count > 1 && <span className="num text-ink-2"> ×{count}</span>}
                    {detail && <span className="text-ink-2"> · {detail}</span>}
                    <div className="text-caption text-ink-3">{auditActor(a.actor).text} · <span className="num">{formatDate(a.createdAt)}</span></div>
                  </li>
                );
              })}
            </ul>
          </Disclosure>
        )}
        <Disclosure summary={<Title id="details">Details</Title>}>
          <dl className="text-body grid gap-x-6 gap-y-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <dt className="text-ink-3">Interview</dt>
            <dd>{meeting && candidate.meetingProvider ? `Human-led interview on ${MEETING_LABELS[candidate.meetingProvider]}` : candidate.mode === "text" ? "Text mode" : "Voice mode"}</dd>
            {!meeting && (
              <>
                <dt className="text-ink-3">Rounds answered</dt>
                <dd className="num">{roundsCovered} of {review.roundCount}</dd>
              </>
            )}
            {adjusted && (
              <>
                <dt className="text-ink-3">Adjustments</dt>
                <dd>
                  {[candidate.timeFactor > 100 ? `Extra time ${candidate.timeFactor - 100}%` : null, candidate.allowText ? "Typed answers allowed" : null].filter(Boolean).join(", ")}
                  <span className="text-caption block text-ink-3">Set when the candidate was invited. They change how the interview runs, not the scorecard.</span>
                </dd>
              </>
            )}
          </dl>
          {otherNotes.length > 0 && (
            <ul className="text-body mt-4 space-y-2 text-ink-2">
              {otherNotes.map((n) => (
                <li key={n.key}>{n.title ? `${n.title} ` : ""}{n.body}</li>
              ))}
            </ul>
          )}
        </Disclosure>
        <Disclosure summary={<Title id="data">Data and deletion</Title>}>
          <p className="text-body text-ink-2">
            {candidate.purgeAfter
              ? `The transcript, scores, flags, notes, personal details and adjustment settings are scheduled for automatic deletion on ${formatDay(candidate.purgeAfter)}. The invite record, the decision and audit entries (under a pseudonym) are kept.`
              : "No deletion date set yet."}{" "}
            {/* The approved texts stay as they are; a recorded interview adds one sentence. */}
            {recorded
              ? "This interview was recorded (the candidate's camera when they had one, their voice and the interviewer's voice). The recording is deleted with the transcript."
              : "This tool stores no video or audio."}
          </p>
          <p className="mt-3">
            {/* A plain anchor: the export is a file, not a page to prefetch. */}
            <a className="ui-btn ui-btn-sm" href={`/api/candidates/${id}/export`} download>Download this candidate&apos;s data</a>
          </p>
          <Help>A JSON file with the transcript, scorecard, signals and your review, for when a candidate asks for a copy.</Help>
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
        </div>
      </div>

      {/* Last in the page so the sticky bar stays pinned to the foot of the screen the whole way down. Only a click here writes a decision. */}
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
