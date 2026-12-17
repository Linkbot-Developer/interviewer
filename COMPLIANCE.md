# Compliance notes

**These are engineering notes, not legal advice.** They describe what the software does and list questions to settle before using it with real candidates. Hiring-AI rules differ by place and change often. The recruiter must confirm their obligations with qualified counsel.

## What the software does

| Area | Behaviour | Where |
|---|---|---|
| AI disclosure | The lobby states that the interviewer is AI, before anything is captured. The interviewer introduces itself as an AI. The tile is labelled "AI interviewer". | `src/components/candidate/lobby.tsx`, `src/lib/interview/prompt.ts` |
| Consent | The interview cannot start without an explicit, unticked-by-default checkbox. The time of consent and the version of the notice shown are stored and audited. The candidate can withdraw at any point with "Stop and delete my data", which deletes their data and prevents any scorecard. | `src/app/api/interview/start/route.ts` |
| What is captured | Transcript text with timestamps; integrity events; camera on/off. No video or audio is stored. Video never leaves the candidate's device: the speech recorder is given the audio track only. Audio does leave the device for speech-to-text (the browser's speech service, or the configured speech provider); the lobby lists every third party in use, built from the live configuration (`src/lib/processors.ts`). | `src/lib/db/schema.ts` |
| What is scored | Transcript content only, against the job's rubric. The candidate's name is replaced with "[candidate]" in every line the scoring model sees (whole words, any letter case). Other details a candidate mentions about themselves, such as a school or a city, are not removed; the model is instructed to ignore them, which is an instruction and not a guarantee. Each score needs a quote that is checked word for word against the transcript; a score without one is withheld, and quotes shorter than four words do not count. If the model fails, the scorecard is marked as failed and retried; substitute scores are never invented. | `src/lib/report/` |
| What is never scored | Face, appearance, accent, voice, age, gender, or any inferred protected trait. No emotion or facial-expression analysis exists in the code. | whole codebase |
| Delivery metrics | Pace and filler words are shown to the recruiter, labelled as not for comparing candidates, and are excluded from the evidence summary. | `src/lib/report/metrics.ts` |
| Integrity signals | Tab or window blur, paste, long silence, camera off, connection drops and answers that read like instructions to the AI are disclosed in the lobby and shown to the recruiter as timestamped flags. They change no score and trigger no action. | `src/app/api/interview/events/route.ts` |
| Human oversight | The report header reads "Decision support for a human reviewer, not a hiring decision." The evidence band is calculated in code from scores and weights. Shortlist, hold and reject exist only as recruiter buttons. No code path sets a decision from model output. | `src/app/dashboard/actions.ts` |
| Retention | Default 30 days after the interview, configurable. Expired data is deleted by maintenance that runs every minute inside a long-running server (`src/instrumentation.ts`). On Vercel, which has no long-running process, it runs from signed-in recruiter traffic at most once every 5 minutes (`src/lib/maintenance-trigger.ts`), plus a daily scheduled call to `/api/cron/maintenance` at 03:00 UTC (`vercel.json`); with no recruiter traffic, deletion can wait up to a day. A recruiter can delete one candidate's data at once, and a candidate can delete their own. After deletion the local database file is rewritten so the text cannot be recovered from it. Lowering the retention period in Settings also brings forward deletion dates already set (never later); raising it affects only new interviews. A hosted database and any back-ups follow their own provider's behaviour. | `src/lib/retention.ts` |
| Review | Each job has a review mode, set by an administrator. Rate first (the default): a reviewer scores every competency from the transcript and evidence quotes before the AI's assessment (its fit, summary, strengths, concerns and scores) is shown to them. Assisted: the AI's assessment is shown from the start. The rule lives in one function (`aiAccess` in `src/lib/review/visibility.ts`) used by the review page, the compare page and both downloads. A random share of interviews (about 20%) is drawn for a blind second rating; that rater sees the transcript only, with no AI assessment, quotes, decision or note, in either mode, and these are also withheld from them in the candidate download, the job CSV and the compare page. The AI assessment and every rater's ratings go into a candidate's data copy once a human decision is recorded. Tables: `ratings` (every saved rating, append-only), `ai_views` (when a reviewer first saw AI numbers), `agreement_snapshots` (monthly sums, no candidate id). Erasure deletes `ratings` and `ai_views`; the snapshots carry no candidate data. | `src/lib/review/` |
| Audit | Logins (successful and failed), logouts, candidate views, score overrides, decisions (old value → new value), exports, reopened interviews, failed scorecards and deletions are logged with actor and time. Each audit entry names the person who acted (their own sign-in email) instead of one shared login. Account changes (user_created, user_disabled, user_enabled, user_role_changed, user_password_reset) are audited without password material. The users table holds staff name and email until an administrator disables the account (no deletion path yet). Rows are not tamper-evident. | `src/lib/audit.ts` |

## Checklist for the recruiter

### AI disclosure
- [ ] Tell candidates about the AI interview before they receive the link (job advert or invitation), not only in the lobby.
- [ ] Review the lobby wording against your local notice rules. Some laws require specific content or advance notice periods.
- [ ] Name your vendors in your privacy notice: the model provider, any speech provider, and the avatar provider. In Chrome, built-in speech recognition sends audio to Google.

### Consent
- [ ] Decide your lawful basis for processing. Consent in a hiring context may not be considered freely given in some jurisdictions; you may need another basis.
- [ ] Offer an alternative. The lobby tells candidates they can ask for an interview with a person and shows the contact you enter in Settings. The software does not track these requests: make sure someone answers that contact and keeps a record.
- [ ] Offer accommodations. Interviews are voice only by default. Typed answers and extra time are available per candidate, but only if the recruiter sets them on that candidate's link, so make sure candidates know how to ask and that requests are answered before the link expires. A voice-only process can disadvantage candidates who are deaf, have a speech difference or cannot use a microphone; confirm with counsel that your adjustment process is adequate.

### Human oversight
- [ ] A trained person reads the transcript before every decision. Do not decide from the band or scores alone.
- [ ] Never sort, filter or reject in bulk on the AI scores. The comparison table lists candidates alphabetically for this reason.
- [ ] Treat integrity flags as prompts for a conversation, not as findings.
- [ ] Do not use demo-mode scores. They are a placeholder heuristic, and are labelled as such.

### Adjustments

- Interviews are voice only. A recruiter can allow typed answers for one candidate when creating the link. Like extra time, this is stored with the candidate, shown on the review page and in the audit log, not sent to the AI model, and may reveal health-related information.
- A recruiter can give a candidate extra time (25%, 50% or double) when creating the link. The setting is stored with the candidate, shown on the review page, recorded in the audit log, and deleted with the candidate's data. It is not sent to the AI model and does not change any score.
- An extra-time setting may reveal that a candidate asked for an adjustment, which can be health-related information. Limit who can see it, and confirm with counsel how it should be recorded.
- Candidates are warned about two minutes before the planned time runs out. The lobby tells candidates who to contact to ask for an adjustment or an interview with a person.

### Session monitoring

- The interview page records, and shows the recruiter: how often and how long the candidate left the tab or window, how many characters were typed on the page outside an answer box (a count, not the text), pastes, copies, keyboard shortcuts, whether the browser reports more than one screen, long silences, camera off and connection drops. The review page shows counts, the typed text and a timeline.
- A website cannot see the names of other tabs, other windows, running applications, or anything typed outside the page. The product does not do this and says so to both candidate and recruiter. Doing it would need software installed on the candidate's computer, which is a different legal footing; decide that with counsel first.
- Only the number of characters typed outside an answer box is stored, not the text. Rows recorded before 2026-12-14 may still hold the text itself until their retention date; they are deleted with the rest of the candidate's data.
- These are observations for a person to interpret. They are not scored, ranked, or used to reject anyone automatically. Keystroke and activity monitoring of job applicants is regulated in several places (for example under GDPR and some US state laws); confirm the notice and the lawful basis with counsel.

### Data retention
- [ ] Set the retention period in Settings to match your policy and local law. Some places require you to keep hiring records for a minimum time; others require prompt deletion.
- [ ] Have a process for access, correction and deletion requests. Deleting from the review page removes the transcript, report, events and contact details and keeps a pseudonymous record: the invite record with its status and dates, the interview type, the decision and who made it, and the audit entries under a pseudonym. "Download this candidate's data" on the review page produces the copy to send for an access request.
- [ ] Confirm retention and training terms with each vendor. Check your data-processing agreements and any cross-border transfer requirements.
- [ ] Back-ups of the database file are your responsibility, including deleting from them.

### Bias monitoring
- [ ] Before real use, test the guide and scoring on sample transcripts and have people check the results.
- [ ] Monitor outcomes by group on an ongoing basis (for example, selection rates and impact ratios). This software does not collect demographic data, so you need a separate, voluntary process for it.
- [ ] Review the generated guide. Remove questions that could elicit protected information or disadvantage a group.
- [ ] Transcription quality can vary with accent, speech differences and audio conditions, which may affect the transcript that scoring reads. Candidates cannot correct the transcript by typing unless typed answers were allowed for them, so take this into account when reading.
- [ ] Re-test when you change the model, the prompts or the rubric.

## Laws that may apply

This list is a starting point, not a complete or current statement of the law.

- **NYC Local Law 144 (automated employment decision tools).** May apply when a tool substantially assists hiring decisions for candidates or roles in New York City. It involves an independent bias audit, a public summary of the audit, and advance notice to candidates. Ask counsel whether your use of the scorecard falls within it.
- **EU AI Act.** AI systems used for recruitment and candidate evaluation are classed as high risk, with duties for providers and deployers such as risk management, human oversight, logging, transparency and informing candidates. Emotion recognition in the workplace is prohibited; this software does not do it. Confirm which duties and dates apply to you.
- **GDPR and UK GDPR.** Lawful basis, transparency, data minimisation, retention, data-subject rights, rules on solely automated decisions (Article 22), and likely a data protection impact assessment.
- **Illinois.** The Artificial Intelligence Video Interview Act (notice, consent, limits on sharing, deletion on request), amendments to the Illinois Human Rights Act on AI in employment decisions, and BIPA if biometric identifiers were ever processed. This software does no face or voice analysis.
- **Other US state and local rules**, for example in Maryland, Colorado and California, plus federal anti-discrimination law (Title VII, ADA, ADEA) and EEOC guidance.
- **Your own jurisdiction.** Many countries have data-protection and employment laws that apply even without AI-specific rules, for example Singapore's PDPA.

## Human-led interviews on meeting platforms

When transcript import is switched on for a platform (Settings, off by default):
- The candidate's private link shows a separate notice (version `meeting-2026-12-14.4` in `src/lib/meetings/import.ts`) and asks them to agree or decline before the meeting. Declining does not cancel the interview. Nothing is imported without agreement; withdrawing after an import deletes their data.
- Only text is imported. Recording and transcription are the platform's own features under the agency's account; tell the candidate at the start of the meeting and follow the platform's consent banners. Lark (Minutes) and Zoom's fallback path need a cloud recording to exist; we never start one and never download it.
- The recruiter chooses which speaker is the candidate; only that speaker's words are assessed, under the same transcript-only scoring rules.
- Google Meet: Google states its Meet REST API is not intended for evaluating people. Get legal advice before enabling Meet import.
- The platform tokens can read meetings across the organisation. The speaker preview is the check that the right meeting was imported; restrict the app's scope on each platform (docs/meetings.md).
- Calendar invitations hold the candidate's name, email and private link in the agency's calendar system; deleting the candidate, or retention expiry, cancels them. The data is deleted first; a cancellation that fails is retried by the daily maintenance job.
- A candidate can withdraw on their private link even after it has expired; a withdrawal during an import removes what the import wrote.
- Changing the notice wording means bumping `MEETING_NOTICE_VERSION`; imports then need fresh agreement.
- Meeting notice `meeting-2026-12-14.4` (2026-12-14) replaces text that was false for Lark and Zoom ("We keep no audio or video" beside a recording kept in the agency's account). It now says this tool stores no audio or video; the platform may record and keeps its own transcript in the agency's account; this tool's deletion does not delete those copies; it lists the services that handle the data (platform, hosting, database, AI model, calendar), says they may be outside the country, names the audit record that stays after deletion, and states the right to ask for a copy, a correction or deletion. Version `.3` (processor list only) is superseded: candidates who agreed under `.2` or `.3` must agree again before an import.

## Multi-stage interviews

- Multi-stage interviews (2026-12-14): a job can run its rounds as several sessions ("stages"), combined, scheduled or gated. Each stage is its own session with its own consent, notice record, transcript and scorecard. A candidate moves to the next stage only on a recruiter's click (Advance); no timer, score or model output does it (source-scan guard on stage transitions). In scheduled mode a stage opens only when its date has come and the previous stage was advanced.
- Notice for multi-stage applications: a stage block above the notice states the number of stages, that consent is asked at each one, who decides, that later interviewers may read earlier answers, what a later AI interviewer may be told (topics only, never scores or answers), and that stopping and deleting at any stage deletes all (withdrawing a meeting agreement deletes only that stage). It has its own stored version: the effective notice version plus `#stages.<STAGES_NOTICE_REV>` (currently `#stages.4`, `src/lib/env.ts`; revision 4 aligns the kept-after-erasure wording with the code). Single-stage links keep their text and version. Change the stage text: bump `STAGES_NOTICE_REV`.
- Retention for stages: data is deleted N days after the last stage ends, or after the agency decides not to continue; never while a stage is planned or open; Advance and a new stage restart the clock. Replaces "N days after the interview" in the Retention row for multi-stage applications. In any case a multi-stage application is deleted no later than a cap after it was created: min(6 × retention days, 180) days (`stagesMaxRetentionDays`, `src/lib/retention.ts`). The cap wins over pending stages, and a stage window ending after it is refused. The candidate notice states the cap in days. The cap value is an owner and counsel decision (C2).
- Erasure and export for stages: both work on the application and cover every stage, including ratings by a second rater and calendar invitations. After erasure the application keeps its mode, status and creation date, the stage sessions (position, status, interview type, link expiry), per-stage decisions and cancellations with their dates and who made them, and audit entries under a pseudonym. It does not keep the stage titles or plan (including recruiter-written gaps), or the dates and times of the stages (`src/lib/retention-columns.ts`).
- Withdrawing on a meeting stage (2026-12-14, owner decision D-S1): "Withdraw my agreement" on a meeting stage page deletes that stage's transcript and notes and ends that stage; it does not delete other stages. "Stop and delete my data", available on every stage page including the meeting page and an expired link, erases the whole application. The audit record notes the withdrawal without the candidate's name or words.
- Platform copies: deleting a meeting stage or an application here does not delete what the meeting platform (Lark, Zoom, Teams, Meet) holds in the agency's account. The notice says so on the confirmation, the withdrawn page and the recruiter confirmation. The agency removes those copies in the platform.
- Meeting stages: a candidate who declines a meeting transcript before agreeing cancels nothing; withdrawing after agreeing ends that stage. Calendar invitations for stages after the first are sent only after the previous stage has been advanced.
- Consent per stage: repeated at every session, AI or meeting, because each is a new capture and a new AI interaction. It does not settle the lawful basis; see the consent checklist item.
- Questions for counsel: whether earlier transcripts passed to later human interviewers need their own notice line; whether ratings and recruiter notes are included in a data request; whether the owner's choice to make a meeting-consent withdrawal stage-only (D-S1) is proportionate; the lawful basis across stages; an outer limit on how long an application may stay open.

## Changes that need a review first

Do not ship any change that lets model output reject or advance a candidate on its own, adds analysis of face, voice or emotion, or stores audio or video, without legal review and an update to the candidate notice.

Any change to a candidate-facing notice, consent, closing or withdrawal text that changes its meaning bumps NOTICE_VERSION or MEETING_NOTICE_VERSION in the same release as the text, and adds a line here. The processor list is built from configuration, so changing a provider changes the notice: bump the version with it. The multi-stage notice has its own revision (STAGES_NOTICE_REV); bump it with any change in meaning to the stage text.

## Interview recording

Recording of AI interviews stores audio and video, which the rule above forbids without legal review and an updated notice. Legal approved it on 2026-12-16 (see the change record). Nothing is recorded unless all of these hold:

- `RECORDING_APPROVED_AT` is set to the date of the legal sign-off (`src/lib/recording/availability.ts`). Without it nothing is recorded and no notice shows the recorded text.
- Recording storage, server speech, ffmpeg and `SESSION_SECRET` are all configured (`recordingReadiness()`).
- The session is an AI interview. A person-led meeting is never recorded by this tool.

When all of these hold, every AI interview is recorded. There is no per-job choice (removed on 2026-12-17; `jobs.record_session` is kept but no longer read). When they do not hold, the dashboard's setup notes and each job's page say that interviews are not being recorded, and why. Each candidate's choice is fixed when they join (`candidates.recording`), so a later change in configuration never changes what a candidate agreed to.
- The candidate joins by voice. Typed answers (an adjustment) are never recorded.

What is recorded: the candidate's camera, their voice and the interviewer's voice, from Join to the end. The interviewer's voice is the server speech the room plays. Sentences the browser could not capture are recreated on the server, but only sentences whose signature this server issued, and the review page says when that happened. When the interview has ended, the pieces are joined into one MP4 file of the whole interview, stored beside them (`src/lib/recording/whole.ts`). If the candidate's browser cannot record, the interview goes on, nothing more is stored, the server keeps a marker row saying so, and the review page says the recording is missing.

Where it is kept: a private Cloudflare R2 bucket (the candidate's browser uploads each two-minute piece straight to it, with a link this server signs for that one file, its type and its exact size, valid for ten minutes), or files on the server's disk. Recordings are only ever served through authenticated routes, never as public or presigned read links. Every first view per person per day is audited as `recording_viewed`, and every download as `recording_downloaded`.

How long: the same as the transcript. Erasure, whether by request, at the end of retention or by the candidate's own withdrawal, deletes the rows and queues the files, the whole-interview MP4 included, in the same database batch. The queue is retried until the store confirms. A piece uploaded during the erasure is caught by a second deletion of the candidate's folder 15 minutes later. As a last resort the R2 bucket deletes anything under `rec/` after 430 days (a lifecycle rule; longer than the longest retention of 365 days, because R2 has no expiry per file).

What is not done: no analysis of face, voice or emotion; no scoring from the recording (the assessment still reads only the transcript). A blind second rater hears the recording with captions, and the page does not show them the video. The video bytes still reach their browser, so this is a presentation rule, not a technical barrier. Blind second raters cannot download.

Notice: a recorded session stores its consent under the effective notice version plus `#rec.1.<store>` (before any `#stages.N`). Unrecorded sessions keep exactly today's version and text. The recorded wording (`CAPTURED_RECORDED`, `IN_SHORT_MEDIA_RECORDED`, and the recorded variants of the retention, who-sees and stop texts in `src/components/candidate/wording.ts`) was approved by legal on 2026-12-16. The processor list adds Cloudflare R2 when it is the store.

Questions put to counsel before switching it on (approved 2026-12-16):
- the lawful basis for recording, and whether consent is valid when declining means no interview (offer a person-led or unrecorded alternative);
- the notice wording above;
- whether biometric-data rules apply in the jurisdictions concerned (recordings are not analysed, but they contain faces and voices);
- that the retention period is right for recordings;
- that blind second raters should hear but not see.

## Change record

- 2026-12-17: Every AI interview is recorded once the server is ready (legal sign-off, storage, server speech, ffmpeg, `SESSION_SECRET`), at the owner's request. The per-job switch and its audit event are retired; old `recording_setting_changed` rows keep their label. The notice text and version are unchanged: a recorded session still stores `#rec.1.<store>`, and its wording now shows for every AI interview on a ready server. The whole interview is also stored as one MP4 file, deleted with the rest. **Legal approved recording with each job off by default: confirm with counsel that recording every AI interview is covered, and that the multi-stage notice (`STAGE_CHOICE_STOP` and the stage texts) says the AI interview is recorded where it is.**
- 2026-12-16: Recording storage moved from Vercel Blob to a private Cloudflare R2 bucket (`interviewer-recordings`, Eastern North America), at the owner's request. Recorded sessions now store consent under `#rec.1.r2` instead of `#rec.1.blob`, and the notice's processor list names Cloudflare R2 instead of Vercel Blob. The notice wording is otherwise unchanged. **Legal approved the text with Vercel Blob as the processor: confirm the new processor with counsel.** No recording was kept in Blob (the only test recording was erased the same day). The Blob store can be removed.
- 2026-12-16: Legal approved interview recording and the recorded notice text (`#rec.1`), as reported by the owner. Set `RECORDING_APPROVED_AT=2026-12-16` in each environment that may record; each job still records only when an administrator turns it on.
- 2026-12-17: Assisted review mode can be switched on per job by an administrator; the build no longer blocks it (`ASSISTED_MODE_ALLOWED` removed). In Rate first the AI's assessment now opens for a reviewer once they have scored every competency, as `docs/design/system-design.md` specified; before, it never opened. Each reveal is still recorded in `ai_views`. The agreement report's AI-minus-first figure uses AI scores of Assisted jobs only, so a Rate first candidate's AI score cannot be worked out from two downloads. The scorecard and the AI summary are one "Assessment" panel on the review page; its fit labels are "Strong fit", "Good fit", "Possible fit", "Weak fit" and "Not enough evidence". Counsel to confirm that the candidate notice ("an AI-prepared summary") covers the fit wording.
- 2026-12-16: Interview recording built and switched off (see "Interview recording"). Adds the `recording_pieces` and `blob_deletions` tables, `candidates.recording`, `jobs.record_session` and `turns.at` (migration `0015_recording`). The erasure ledgers classify the new column and table. No notice text changes for unrecorded sessions.

- 2026-12-14: Erasure now also clears extra time, typed-answer permission, adjustment-request time, interview mode and timestamps, consent and notice-version fields; keeps a tombstone (id, job, status, dates, interview kind) and the decision record (decision, when, by whom) until a retention period is set. Audit rows of an erased candidate use a keyed pseudonym, no free text, and one neutral code (candidate_request) for adjustment actions. The candidate notice processor list adds Vercel (hosting), Turso (database, when remote) and the configured calendar provider.
- 2026-12-14: Each spoken answer is marked by how it was transcribed: voice (server transcript, verified by a signed receipt), device (the candidate's browser speech service, not checked by the server) or text (typed).
- 2026-12-14: Candidate notice `2026-12-14.2`: plain-language rewrite with the same disclosures. Changes in meaning: typed text outside an answer box is disclosed as readable by the recruiter; the retention text lists what stays after deletion (invite record with status and dates, interview type, the decision and who made it, audit entries under a pseudonym); the consent names the AI assessment; rights are stated as available at any time, except extra time, other support and a person-led interview, which must be asked for before starting. `2026-12-14` (processor list only) is superseded.
- 2026-12-14: Closing, withdrawn, error and room pages: the closing page no longer promises contact for every candidate ("If there is a next step, the recruiter will contact you"); the withdrawn pages list exactly what the agency keeps, with a separate text for meeting interviews; the claims "answers are saved" now apply only to answers that were sent; two error-page reassurances were removed because they cannot be known.
- 2026-12-14: Typed text outside an answer box is stored as a character count only; rows from before the change may hold the text until their retention date. The candidate notice (`2026-12-14.2`) says counts only.
- 2026-12-14: Calendar invitation wording follows the approved text (`.mission/uiux/artifacts/legal/approved-wording.md` section I); titles read "AI interview: ..." and "Interview with {agency}: ...". No change of meaning for the candidate notice.
- 2026-12-14: Anna's closing statement is fixed code, not model output (`closingLine` in `src/lib/interview/prompt.ts`), and equals the approved closing-page text ("If there is a next step, the recruiter will contact you."). Change both together.
- 2026-12-14: Reviewer ratings are stored in an append-only ledger with the rater's account and whether they had seen AI numbers; about 20% of interviews get a blind second rating by a different person. AI scores are kept hidden (shadow) in Rate first mode, the default for every job, and are used only for an administrator's agreement report. Ratings are erased with the interview; the agreement report keeps monthly aggregate sums (no candidate id, no text, at least 5 pairs per period). Counsel to confirm the notice wording for stored shadow scores before real candidates.
- 2026-12-14: The stored notice version is the constant plus 8 hex characters of a hash of the processor names and region line (`effectiveNoticeVersion()` and `effectiveMeetingNoticeVersion()` in `src/lib/processors.ts`), so turning a processor on or off changes the stored version. The interview start and meeting consent requests must carry the version the page showed: a stale one is refused with 409, a missing one with 400, and nothing is consumed. The server's effective version is stored with the consent. Current constants: `NOTICE_VERSION` `2026-12-14.2`, `MEETING_NOTICE_VERSION` `meeting-2026-12-14.4`.
- 2026-12-14: Multi-stage interviews added (see that section). Multi-stage consents were stored as the effective notice version plus `#stages.2` (revision 2 at the time; superseded by revision 3, see the D-S1 entry below, and the current value is in the Multi-stage interviews section); `NOTICE_VERSION` and `MEETING_NOTICE_VERSION` are unchanged because single-stage text did not change. Release rule: deploy with no candidate in a lobby, because consent versions change.
- 2026-12-14: Owner decision D-S1: withdrawing a meeting agreement on a multi-stage application deletes only that stage; "Stop and delete my data" on any stage page, including an expired link, erases the whole application. Multi-stage notice revision 3 (`#stages.3`). Tests: `tests/sysdesign/stages-b1-round2.test.ts` (D-S1 describe block), `tests/sysdesign/stages-retention.test.ts` (withdraw by token).
- 2026-12-14: Multi-stage notice revision 4 (`#stages.4`): the text of what is kept after erasure now follows `src/lib/retention-columns.ts` (stage plan and stage dates are not kept).
- 2026-12-14: Multi-stage retention cap: min(6 × retention days, 180) days from the application's creation, stated to candidates (tests: `tests/sysdesign/stages-b1-fix1.test.ts`). Declining a meeting transcript before agreeing cancels nothing; later-stage calendar invitations go out only after Advance.

### Notice version history

| Candidate notice | Meeting notice | What changed |
|---|---|---|
| `2026-12-13` | `meeting-2026-12-14.2` | Before the redesign. Meeting text said "We keep no audio or video" next to a kept recording. |
| `2026-12-14` | `meeting-2026-12-14.3` | Processor list adds Vercel, Turso (remote database only) and the configured calendar provider. |
| `2026-12-14.2` | `meeting-2026-12-14.4` | Plain-language rewrite and corrections (`.mission/uiux/artifacts/legal/approved-wording.md`, sections A to O). |
