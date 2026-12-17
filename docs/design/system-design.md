# The system on one page

Interviewer is a web application for a recruitment agency. It runs a first interview with a candidate, turns the transcript into a scorecard, and puts both in front of a recruiter. The recruiter decides what happens next.

The agency installs it once and uses it for its own jobs. There is no multi-tenant layer, no billing and no link to an applicant tracking system.

A person called Ana is invited to interview for a job. She opens a link, reads a notice, and agrees. An interviewer named Anna asks her the questions in the job's interview guide. Ana answers out loud. When she finishes, the app stores the transcript and builds a scorecard. A recruiter reads the transcript, rates the answers, and clicks shortlist, hold or reject.

Three rules hold everywhere in the system.

1. **A person decides.** The AI never makes a hiring decision and never triggers one. Only a recruiter's click writes a decision. A test scans the source to confirm that only one file can write it.
2. **Scoring reads the transcript only.** The scorecard comes from what the candidate said, as text. It does not use tone of voice, face, background, accent or anything else.
3. **No audio or video is stored.** Speech is turned into text and the sound is dropped. Video, where it is used, stays in the candidate's browser.

Every report carries the line "Decision support for a human reviewer, not a hiring decision."

## What it is made of

| Part | What it is |
|---|---|
| Application | Next.js 16 (App Router) with React 19 and Tailwind 4, deployed on Vercel |
| Database | libSQL through Drizzle: Turso in production, a local SQLite file otherwise |
| AI model | Claude Haiku 5.5 through the Anthropic SDK by default, with the Vercel AI Gateway as the second choice |
| Speech | ElevenLabs for text to speech and speech to text, with the AI Gateway as the fallback |
| Avatar | A local illustrated portrait by default, or a Simli hosted avatar when configured |
| Calendars and meetings | Lark, Google and Microsoft calendars; transcript import from Lark, Teams, Google Meet and Zoom |

The code has nine runtime dependencies. Most behavior lives in plain TypeScript modules under `src/lib`, and the pages are thin.

# Who uses it and how

Three kinds of people touch the system.

**Candidates** never sign in. A recruiter invites them by name and email, and the app makes a link that holds a 256-bit random token. The link works for seven days by default and can be set up to 90. The candidate opens it, reads the privacy notice, agrees, and starts.

**Recruiters** sign in with an email and password. They create jobs, invite candidates, read transcripts and scorecards, rate answers, and decide.

**Administrators** are recruiters with more reach. They manage user accounts, change settings (agency name, accent color, logo, retention days, privacy contact, calendar and transcript providers), and read the agreement report. The login set in the environment is the first administrator.

## A recruiter's week

A recruiter pastes a job description and picks a seniority, a length (15, 30 or 45 minutes) and a language. The app asks Claude to write an interview guide. The recruiter reads it, edits it, and publishes it. Publishing locks the guide, so every candidate for that job gets the same questions.

The recruiter then invites candidates. Each invite produces a link, and the recruiter sends it. The app can also send a calendar invitation.

When a candidate finishes, the transcript and scorecard appear on the candidate's page. The recruiter rates, compares candidates side by side, and records a decision.

Eight languages are available: English, Indonesian, Spanish, French, German, Portuguese, Japanese and Mandarin Chinese.

## What the candidate sees

Before anything starts, the candidate reads a notice that says who the interviewer is (an AI), what is recorded (the transcript, not audio or video), who sees it, how long it is kept, and who to contact about their data. The notice carries a version string, and the string the candidate agreed to is saved with them. At the time of writing it is `2026-12-14.2`. A short hash of the list of outside processors is appended, so the saved string changes whenever that list does.

During the interview the candidate can answer by voice. A recruiter can also allow typed answers for a given candidate. The invite carries a time allowance of 100, 125, 150 or 200 percent.

A candidate can stop and withdraw at any point. Withdrawing erases their data.

# Architecture

<!--FIG:architecture-->

<figure>
<figcaption>The browsers talk only to the app. The app is the only part that touches the database or an outside service.</figcaption>
</figure>

The app is one Next.js project. It holds the pages, the API routes and the server actions. The pages are:

- the sign-in page
- the dashboard, which lists jobs
- the new-job page
- a job page, with an invite form and a compare page
- a candidate page
- the audit log
- settings and user management
- the candidate's own page at `/i/<token>`

The app has 18 API routes. Most serve the interview in the candidate's browser: start, state, turn, events, heartbeat, adjustment, end and withdraw. Others handle speech (`/api/stt`, `/api/tts`), the avatar session, meeting consent, CSV and JSON exports, the agreement report, a health check, and the maintenance job.

## Where the model is used

Claude is used in three places, and the app limits each one.

| Use | What the model writes | What code controls |
|---|---|---|
| Guide | Competencies, rubric and questions for a job | The shape of the guide is validated against a schema |
| Interview | An opening line, a short bridge between questions, one follow-up probe, and answers about the role | Core questions and the closing line are fixed text |
| Scorecard | A score, a short explanation and quotes for each competency | Code checks every quote against the transcript before a score is kept |

If the model is unreachable, the interview falls back to a scripted version and the session is marked degraded. If no model is configured at all, the app runs only in demo mode. Demo mode is on outside production and off in production unless `ALLOW_DEMO_MODE` is set to `true`.

## Speech and the avatar

The browser records speech and sends it to `/api/stt`. The server transcribes it and returns the text with a signed receipt. Text to speech goes the other way through `/api/tts`.

Both are metered. The defaults allow 80,000 characters of text to speech, 150 speech-to-text calls and 8 avatar sessions for one interview.

An answer is stored as `voice` only when it comes with a valid receipt. A receipt is an HMAC over the transcribed text and lasts 15 minutes. If the browser's own speech recognition did the work, the answer is stored as `device`. A typed answer is stored as `text`, and only when the recruiter allowed typing. This is how the transcript records where each answer came from.

# One AI interview, step by step

<!--FIG:interview-sequence-->

<figure>
<figcaption>One interview, from consent to the last answer. Messages 3 to 9 repeat for each answer.</figcaption>
</figure>

Ana opens her link. The app checks the token against its stored hash and checks that the link has not expired. She sees the notice and agrees. The app saves the consent and the notice version (messages 1 and 2).

Anna then asks the first question. For every answer after that, the loop in the diagram runs.

1. Ana speaks. The browser sends the text, and the receipt if there is one.
2. The app saves the answer first, before anything else happens. A crash after this point loses nothing.
3. The app works out what Anna says next. If the next question is a core question, Anna says an acknowledgement and then the guide's own words. If the answer was thin, Anna may ask one probe. Only the opening, the bridge, the probe and replies about the role are written by the model.
4. If the model is used, the app sends the transcript so far and a short instruction. It streams the reply back.
5. The app turns each sentence into speech as it arrives, so Ana hears Anna before the whole reply is written.

## The rules that keep the interview fair

An answer gets a probe only if it is shorter than 20 words or contains a figure that can be followed up. The default is one probe per question. The guide can set it from 0 to 2 for each section.

A candidate can ask Anna about the role. Anna answers up to two such side questions, then steers back. Each question has a time budget, and a must-ask question may run over its budget by 25 percent before the interview moves on.

One turn is handled at a time, behind a lock that holds for up to 120 seconds. The model gets two attempts. After that, a scripted line takes over and the session is marked degraded, so a recruiter can see it.

The closing line is fixed code. The model cannot change what Anna says at the end.

## Limits on a session

| Limit | Value |
|---|---|
| Candidate turns in one interview | 80 |
| Total length of one session | 3 hours |
| Time a session can stay paused | 10 minutes |
| Window to resume after a drop | 2 minutes |
| Gap in heartbeats that counts as a drop | 25 seconds |

## What the app watches for

While the interview runs, the browser reports events: leaving the tab, pasting, copying, using a shortcut, a second display, a long silence, the camera turning off, a lost connection. There are 12 kinds in all. They are shown to the recruiter as flags with a count and a time.

They never change a score. They are not read by the scorecard model. When a candidate types, only the count is kept, not the text typed. One interview stores at most 600 events.

One more kind is recorded when an answer looks like an instruction to the AI, such as "ignore the above". The answer is kept as an answer, and the event shows the recruiter that it happened.

# Interview guides and fixed questions

A guide is a structured document, checked against a schema when it is saved.

| Part | Rule |
|---|---|
| Sections | 3 to 8; the last must be the wrap-up |
| Questions in a section | 3 to 6, of which at most 5 are core questions |
| Competencies in a section | At most 4, each with a weight of 1 to 5 and a rubric for low, mid and high |
| Section length | 1 to 45 minutes |
| Time budget for one question | 10 to 900 seconds |
| Section types | 6; two are not scored, the candidate's questions and the wrap-up |

A **core question** is fixed. Anna says it in the guide's words, so every candidate for the job hears the same thing. The model never rewrites it. This is what makes two candidates comparable.

The model writes an initial guide from the job description. A recruiter edits it, and publishing locks it. A locked guide cannot be edited, so a published job cannot drift between candidates.

# Scoring and review

<!--FIG:review-flow-->

<figure>
<figcaption>The scorecard is stored for a person to check against. It does not make a decision.</figcaption>
</figure>

## How a scorecard is made

When the interview ends, the app asks Claude to score each competency from the transcript.

First, the candidate's name is replaced by "[candidate]". The transcript goes to the model as JSON lines, one per turn. The model returns, for each competency, a score from 1 to 5 or null, a short explanation, and up to two quotes.

Then code takes over. Each quote has to appear word for word in the transcript, and it has to be at least 20 characters and 4 words long. A competency keeps a score only if at least one quote passes. Otherwise the score becomes null. A model that cannot back up a score loses it.

The scores roll up into one band for the whole interview. Each competency counts in proportion to its weight.

| Band | Weighted average score |
|---|---|
| Strong | 4.2 or more |
| Solid | 3.4 or more |
| Mixed | 2.5 or more |
| Limited | Below 2.5 |

If the competencies that could be scored carry less than half of the total weight, the band is "insufficient" and no average is shown.

The report is written only when a reviewer clicks "Show AI assessment" on the review page; nothing is generated when an interview finishes or by maintenance. One request claims the candidate (`report_status` pending, `report_requested_at` as the claim token) with one conditional update, so two clicks at once make one model call; the other waits for it. A claim older than 6 minutes belongs to a run that died and the next request takes it over; the stale run cannot write over it, because the write checks the token. A failure is stored with its reason, and the reviewer can try again. A stored report is reused by every later request until a reviewer clicks Regenerate.

## What a recruiter sees

The candidate's page shows the transcript, the scorecard with its quotes, the integrity flags, and the decision buttons. The report header always reads "Decision support for a human reviewer, not a hiring decision."

## Review modes

A job has a review mode. The default is **Rate first**: a rater scores each competency from the transcript before seeing any AI number. Only after every competency has a rating do the AI scores appear. The moment a rater first sees them is written to a table that cannot be edited.

A second rating is drawn for about 1 in 5 interviews. The draw is an HMAC of the interview over a server secret, so it is repeatable and cannot be steered. The second rater is blind, and the same person cannot be both.

The second mode, **Assisted**, shows the AI numbers up front. An administrator switches a job between the two modes on the job page.

## Checking that raters agree

An administrator can open an agreement report. It compares the first and second raters, and compares raters with the stored AI scores. It reports intraclass correlation (ICC, two-way, single rating) and quadratic weighted kappa.

A figure is reported only when there are at least 30 rated pairs. Monthly snapshots are kept once a period holds 5 pairs, so small periods are merged with their neighbors. The report holds counts and sums, not names. Only administrators can open it.

# Multi-stage interviews

A job can have more than one stage, up to 10. A stage is either an AI interview or a human meeting. Three presets exist: Screen, Deep dive and Final; Screen plus Deep dive; and one session with the stages planned afterward. A preset that the guide cannot fill falls back to one session.

An **application** groups the stages of one person. Each stage is one session, one row in the candidates table.

## Three ways to run the stages

| Mode | What happens |
|---|---|
| Combined | One session, one link, one interview. This is the default |
| Scheduled | Every stage gets its own time window, and all links exist from the start |
| Gated | Only the first link exists. The next stage is created when a recruiter advances the candidate |

<!--FIG:stage-states-->

<figure>
<figcaption>The life of one stage. Only the four buttons under Completed move a candidate.</figcaption>
</figure>

## How a stage moves

The state of a stage is worked out when it is read, from the clock and from what is stored. No timer writes "planned", "open" or "missed". A stage whose window has closed without a start reads as missed, with no job needed to mark it.

Only a recruiter's click moves a stage past Completed. The rules are fixed in one table of allowed moves.

- **Advance** needs a stage that is completed or held. It is refused on the last stage.
- **Hold** parks a candidate for later.
- **Shortlist** is for the final stage only.
- **Reject** on a multi-stage application asks for a second confirmation. It cancels every other open stage.
- A recruiter can reschedule a stage that is planned, open or missed, up to 90 days out, and can cancel one that is planned, open, started or missed.

A meeting stage that is withdrawn erases only that stage. A candidate who withdraws erases the whole application.

A link to a stage stays valid for 24 hours after its window closes.

## What the next stage is told

A later AI stage gets a short note on which topics the earlier stages already covered, so Anna does not ask them again. The note holds topics only, taken from verified coverage. It never includes scores, answers or a verdict. At most 5 gap picks are listed.

## Meeting stages

Anna cannot join a video call. A meeting stage is a conversation between a recruiter and a candidate. The recruiter imports the transcript afterward, either from a platform (Lark, Teams, Google Meet or Zoom) or by uploading a `.vtt`, `.srt` or `.txt` file.

An import is refused unless three things hold: the platform is switched on in settings, the candidate's consent is current, and no decision is recorded. A warning appears if the meeting happened more than three hours from its plan.

# Planned: invitations, reminders and the funnel

**Status: designed, not built.** Today the recruiter copies each link and sends it by hand, and the app sends no email of its own. The only message the app can send is a calendar invitation, and only when a calendar is connected.

## The problem

A link that never reaches the candidate means no interview, and today nobody can tell. The recruiter cannot see whether a link was opened, who stopped halfway, or which scorecards have waited longest for a person to read them. Chasing is done by memory.

## What it would do

**Send the invitation.** When a link is created, the app emails it from the agency's own address. The email carries the private link, the date and time if there is one, the length, and who to contact with questions.

**Send at most two reminders.** One goes out three days after an invitation that has not been opened. One goes out 24 hours before a scheduled interview. Reminders stop as soon as the candidate starts, the link expires, or the recruiter switches them off for that job.

**Record the funnel.** Each step of an invitation leaves a small event with a time, so the recruiter can see where people stop.

**Show who is waiting.** A board lists candidates by how long they have waited at their current step, oldest first. It includes scorecards that are ready but have no human rating yet.

## The steps it records

| Step | Triggered by | What is recorded |
|---|---|---|
| Sent | The recruiter creates the link | That an email was sent, and when |
| Delivered or bounced | The mail service reports back | Delivered, or bounced |
| Opened | The candidate loads the link page | That the page was opened, and when |
| Started | The candidate accepts the notice and joins | Started |
| Finished | The interview ends normally | Finished |
| Left early | The interview ends with the candidate gone | Left early, and the last stage reached |
| Waiting for review | A scorecard is ready and nobody has rated it | Waiting since |

"Opened" means the link page was loaded. The email contains no tracking pixel and no tracked links.

## What is stored, and what is not

An event holds the candidate, the step and the time. It holds no email text, no answers, no scores and no assessment of any kind. Events follow the same retention days as the candidate and are erased with them. A test checks the column list, so a content field cannot be added by accident.

## Rules for the candidate

- The email wording is new candidate-facing text. It needs the same approval as the notice before it is used, and it is never changed without a new approval.
- The email says nothing about how the interview went. It never mentions a score, a rating or a decision.
- A candidate who asks not to be contacted must stop receiving messages. The recruiter records the request, and the app sends nothing more to that person.
- The sending address must belong to a domain the agency has verified with its mail service, so messages are not treated as spam.

## What it needs from the owner

1. **A mail service.** The project has none. Any transactional email provider that supports a verified sending domain would do. Adding one is a new dependency and may cost money, so it is the owner's decision.
2. **Approved wording** for the invitation and the two reminders.
3. **Counsel's view** on the basis for emailing candidates and on how a candidate can ask not to be contacted.

## How we will know it works

- **Delivery:** at least 95 of 100 test messages to a set of test mailboxes arrive, measured before any real candidate is invited.
- **Completion:** the share of invitations that end in a finished interview, tracked from the first real use. A target is set after the first 30 interviews, because it cannot be judged earlier.
- **Privacy:** a test confirms an event has no content columns, and another confirms erasing a candidate removes every event for them.
- **Reminders:** a test confirms there are never more than two per invitation and that none is sent after the candidate has started.


# Interview recording

An administrator can set a job to record its AI interviews: the candidate's camera, their voice and the interviewer's voice. Legal approved it on 2026-12-16. Nothing is recorded where `RECORDING_APPROVED_AT` is not set. The full design, with the choices and their reasons, is in `docs/design/recording-plan.md`; the compliance terms are in `COMPLIANCE.md`, "Interview recording".

**Capture.** In the room, `InterviewRecorder` (`src/lib/recording/recorder.ts`) records the camera track and one audio track. That audio track is the microphone and the interviewer's speech, mixed in the page's audio context. It starts a new piece every two minutes. Each piece is kept in IndexedDB until the server confirms it, so a dropped connection or a closed tab loses at most the piece in progress, and a reopened link resumes the upload. A sentence the browser could not mix in is reported by its signed id, and the server mixes it in later.

**Upload and processing.** The browser asks for a piece (`/api/interview/recording/piece`), uploads it (straight to a private Cloudflare R2 bucket with a link the server signs for that one path, type and size, valid ten minutes; or to the server on disk), then reports it complete. After the response, the server turns each piece into one HLS file with ffmpeg (`src/lib/recording/process.ts`). H.264 video is copied as it is; anything else is converted. The daily maintenance job retries any piece that failed, marks pieces that never arrived as lost, and empties the deletion queue.

**Playback.** The review page builds one playlist from the processed pieces. Each piece is placed by the server time it ended, so it lines up with the transcript turn times (`turns.at`). Every byte is served through a recruiter-authenticated route. The transcript times become play buttons, and the turn playing is highlighted. A blind second rater gets sound and captions only, and no download.

**Erasure.** The files are deleted with the candidate, from the same database batch that deletes the rows, through a queue that retries until the store confirms. See "Privacy and the data lifecycle".

# Data model

<!--FIG:data-model-->

<figure>
<figcaption>The main tables. One row in candidates is one session, and an application groups the sessions of one person.</figcaption>
</figure>

There are 15 tables, built by 14 migrations. The six in the diagram carry the interview. The other nine support them.

| Table | One row is | Notes |
|---|---|---|
| `settings` | The agency's settings | One row; retention days, branding, providers |
| `calendar_events` | A calendar invitation sent for a stage | Kept so a recruiter can see what was sent |
| `integrity_events` | One flag raised during an interview | One of 12 types, with a time |
| `audit_log` | One recorded action | 45 action types; written by the server only |
| `users` | A recruiter or administrator | Roles are admin and recruiter; passwords are hashed with scrypt |
| `sessions` | A signed-in browser session | Can be revoked, for example when a password changes |
| `rate_limits` | A counter for one limit and one key | Backs the sign-in and start limits |
| `ai_views` | The moment a rater first saw AI numbers | Append only, enforced by a trigger |
| `agreement_snapshots` | Summed rating counts for one month | Holds no names |

## What a candidate row holds

A row in `candidates` has a kind (AI or meeting), a status (invited, started or completed), and, once a recruiter has acted, a decision (shortlist, hold, reject or proceed). It stores the name and email, the hash of the link token, the notice version the candidate agreed to, a time allowance, a purge date, and the id of its application and its position in the stage plan.

The turns table stores each spoken or typed answer with its source (voice, text or device). The ratings table is append only, enforced by a trigger: a correction is a new row, not an edit.

# Privacy and the data lifecycle

<!--FIG:data-lifecycle-->

<figure>
<figcaption>Every row has a purge date. Erasure removes the person and keeps a bare record of what happened.</figcaption>
</figure>

## What is stored

For one candidate the app keeps: name and email, the transcript, integrity flags, the scorecard, recruiter ratings and notes, and the decision. It stores no audio and no video. The browser's microphone and camera stay in the browser.

## How long it is kept

A **retention period** is set in settings. It defaults to 30 days and can be 1 to 365.

The purge date of a single-stage invite starts as the link's expiry plus the retention days. When the interview ends, it is reset to the end time plus the retention days. A multi-stage application shares one date, capped at the earlier of six times the retention days and 180 days from creation.

A purge never touches a session that is running.

## Three ways data is erased

1. **The recruiter deletes it.** Immediately, from the candidate's page.
2. **The candidate withdraws.** Immediately, from inside the interview, or by contacting the agency.
3. **The purge date passes.** The maintenance job finds the row and erases it.

Erasure is one database batch: all of an application's sessions go together, or none do.

## What erasure leaves behind

| Removed | Kept |
|---|---|
| Name and email | The row's id, the job, its status and dates |
| Transcript, integrity flags, scorecard | The kind (AI or meeting) |
| Ratings, notes and adjustments | The decision, and who made it |
| The link token hash | Audit rows, under a pseudonym |

The name becomes "Deleted candidate" and the email becomes "deleted@invalid". In the audit log the candidate's id is replaced by a pseudonym in the form `erased_` plus an HMAC, so the log still shows that something happened to one person without saying who.

On a local database file, erasure also overwrites freed pages, checkpoints the write-ahead log and vacuums the file, so deleted text does not linger on disk.

Which columns are kept, cleared or replaced is written down in one place in the code (`retention-columns.ts`).

## Outside processors

The notice names every outside service that receives candidate data: the AI model, the speech service, the avatar service when used, and the calendar and meeting platforms when used. The stored notice version includes a short hash of that list.

The compliance notes in the repository set out the legal basis for each jurisdiction. They are written for a lawyer to review, and the checklist near the end of this document lists what is still open.

# Security

## Signing in

Passwords are hashed with scrypt, must be 12 to 256 characters long, and are checked against a list of common passwords. The session cookie is `rec_session`. It is signed with an HMAC and expires after 12 hours. A second cookie, `rec_device`, lasts 180 days and marks a known device so that it gets a more generous sign-in limit.

A candidate's cookie is `iv_session`. The link token is 256 bits, and the database holds only its SHA-256 hash, so a copy of the database does not give out working links.

## Rate limits

| Action | Limit |
|---|---|
| Sign-in attempts | 10 minute window. A known device gets 10. Others get 8 per address, and 30 overall (300 overall behind a trusted proxy, where addresses can be told apart) |
| Starting an interview | 30 per 10 minutes per address behind a trusted proxy; 300 in total when addresses cannot be told apart |
| Adjustment and withdraw | 10 per address per window behind a trusted proxy; 120 in total otherwise |
| Meeting consent | 30 per address per window behind a trusted proxy; 300 in total otherwise |

Counters live in the `rate_limits` table, except the heartbeat limit, which is held in memory. `TRUSTED_PROXY_HOPS` (0 to 5) tells the app how many proxies to trust when it reads a client's address.

## Headers and input limits

Every page carries a content security policy with a per-request nonce and `strict-dynamic`. The proxy file lists which routes need a signed-in recruiter.

Request bodies are capped: turn text at 6,000 characters, speech-to-text uploads at 4 MB, text to speech at 1,200 characters.

## Limiting what the model can do

An interview is open text, so a candidate can try to steer the model. Three things limit what that can do.

- The model never writes a decision. Only one file writes it, and a test reads the source to enforce that.
- Core questions and the closing line are fixed text, so the model cannot be talked into changing them.
- Quotes in a scorecard must match the transcript, so a made-up justification loses its score.

## Secrets

`SESSION_SECRET` must be at least 32 characters. The maintenance route needs `CRON_SECRET`, at least 24 characters, and answers 404 when it is unset. Secrets are read from the environment only.

# Running it

## Hosting

The app runs on Vercel with Turso as the database. Locally it runs against a SQLite file. A Dockerfile (Node 22, port 3000) is included for hosting elsewhere. A backup script, `ops/backup.sh`, keeps 14 days of copies.

The health route, `/api/health`, answers 200 when the app is healthy and 503 when it is not.

## Maintenance

One job does all the background work. It runs seven steps.

| Step | Who it serves | What it does |
|---|---|---|
| Sweep | Candidates | Ends sessions that have gone stale |
| Snapshots | Recruiters | Builds monthly agreement counts |
| Purge | Recruiters | Erases rows past their purge date |
| Calendar | Candidates | Retries calendar cancellations that failed |
| Orphans | Candidates | Removes rows with no parent |
| Recording | Candidates | Marks pieces that never arrived as lost, retries processing, deletes queued recording files |
| Prune | Candidates | Trims old counters |

A lease of 5 minutes keeps two runs from overlapping. The candidate-facing steps have a 20-second budget and the recruiter steps have 120 seconds, so a slow step cannot hold up a candidate's page.

On Vercel the job runs daily at 03:00 UTC by calling `/api/cron/maintenance`. In a local or container run, a timer in the app calls it every 60 seconds.

## Configuration

The settings that matter most:

| Setting | Default |
|---|---|
| Claude model | `claude-haiku-5-5` |
| Gateway model | `anthropic/claude-haiku-5.5` for the interview, `anthropic/claude-opus-5.5` for analysis |
| Speech models | ElevenLabs `eleven_flash_v2_5` for speech, `scribe_v2` for transcription |
| Gateway speech | `openai/tts-1` and `openai/gpt-4o-mini-transcribe` |
| Link lifetime | 7 days, up to 90 |
| Retention | 30 days, 1 to 365 |

# What the paid services cost

Three outside services bill by use: Claude writes the interviewer's replies and the scorecard, ElevenLabs turns text into speech and, in some browsers, speech into text, and Simli streams the video avatar. This section prices only those three. Hosting, the database and reviewer time are left out.

All prices are in US dollars. They were read from each provider's public price page on 14 December 2026, and providers change them, so check the pages before you rely on a total.

## The prices

| Service | What the app uses it for | Price |
|---|---|---|
| Claude Haiku 5.5 | Interviewer replies and the scorecard | $0.10 per million input tokens and $0.50 per million output tokens. Cached input costs $0.01 per million to read and $0.125 per million to write (prompts up to 100,000 tokens). |
| ElevenLabs Flash v2.5 | The interviewer's voice | $0.04 per 1,000 characters |
| ElevenLabs Scribe v2 | Transcribing the candidate, only when the browser cannot do it | $0.20 per hour of audio |
| Simli | The video avatar | Free for 50 minutes a month. Hobby $10 for 1,000 minutes ($0.01 a minute), Pro $49 for 5,500 ($0.0095), Scale $249 for 27,500 ($0.009). |

Sources: platform.claude.com/docs/en/about-claude/pricing, elevenlabs.io/pricing/api, simli.com/pricing.

Claude and ElevenLabs charge for what is used. Simli charges a monthly plan with minutes included. Each Simli plan also limits how many avatars can stream at the same time. That limit was not checked, so look at it before choosing a plan.

## What one interview uses

The figures below are estimates, not measurements. They assume a 30 minute interview in which the interviewer speaks for about a third of the time, which is roughly 9,000 characters across 20 replies.

- **Claude.** Each reply reads the guide (cached) and the transcript so far, and writes about 120 tokens. The scorecard reads about 8,000 tokens and writes up to 6,000. Together that is about one cent.
- **Speech out.** 9,000 characters at $0.04 per 1,000 is $0.36. This is the largest cost of the interview without an avatar.
- **Speech in.** The app uses the browser's own speech recognition when there is one, and that costs nothing. Only a browser without it sends audio to ElevenLabs. Fifteen minutes of candidate speech would cost $0.05.
- **Avatar.** The default is the local portrait, which is free. The Simli avatar streams for the whole interview: 30 minutes at $0.01 is $0.30.

| Part of one 30 minute interview | Cost |
|---|---|
| Claude | $0.01 |
| Speech out (ElevenLabs) | $0.36 |
| Speech in (ElevenLabs), only if the browser cannot | $0.00 to $0.05 |
| Avatar (Simli), only if switched on | $0.00 to $0.30 |
| **Total** | **$0.37 to $0.72** |

## The most one interview can cost

The limits in the app cap each interview, so a leaked link cannot run up a large bill. At the ceilings:

- Speech out is limited to 80,000 characters, which is $3.20.
- An interview lasts 3 hours at most. Three hours of transcribed audio is $0.60, and three hours of avatar streaming at $0.01 a minute is $1.80.
- At 80 answers, Claude would cost under $0.30 (an estimate).

Together that is about $5.90. A normal interview costs a small fraction of it.

## Cost per month

The table assumes 30 minute interviews. "Voice only" uses the local portrait and browser speech recognition. "With avatar" adds the cheapest Simli plan whose included minutes cover the month.

| Interviews a month | Voice only | Simli plan needed | With avatar |
|---|---|---|---|
| 50 | $19 | Pro, $49 (1,500 minutes) | about $68 |
| 200 | $74 | Scale, $249 (6,000 minutes) | about $323 |
| 1,000 | $370 | Scale, $249, plus overage (30,000 minutes) | about $640 |

At 1,000 interviews the 30,000 minutes exceed the 27,500 that Scale includes. Simli's price page does not give an overage rate. The table assumes the Scale rate of $0.009 a minute for the extra 2,500 minutes, which adds about $23.

Two things change these totals. Browsers without built-in speech recognition add up to $0.05 an interview for transcription, which is $2.50, $10 and $50 at the three volumes. And a Simli plan is a fixed fee, so at 50 and 200 interviews a month the avatar costs more than everything else combined. The free plan's 50 minutes cover fewer than two interviews.

# Before the first real candidate

These are the items to finish before a real person is invited. Each is a task, not a risk the system hides.

1. **Have counsel review the notice and the compliance notes.** The questions are written down in the compliance document: the legal basis in each place the agency recruits, whether an interview with an AI needs a separate disclosure, and how long transcripts may be kept.
2. **Set the privacy contact.** Production refuses to send invitations until the settings page has a contact address for data requests.
3. **Set the retention days** to what counsel allows. The default is 30.
4. **Set the secrets.** `SESSION_SECRET` of 32 or more characters, `CRON_SECRET` of 24 or more, and the keys for the AI model and speech service.
5. **Decide which jobs use Assisted mode.** Rate first is the default. Read the agreement report before you switch a job to Assisted: it needs at least 30 pairs, and the figures should hold up for every competency.
6. **Run one full interview end to end** on the production deployment: invite, interview, scorecard, rating, decision and erasure.
7. **Check the health route and the maintenance job.** Confirm that `/api/health` answers 200 and that the first daily run completes all seven steps.
8. **Set up backups** if the database is a local file. Turso keeps its own.
9. **Confirm the calendar and transcript providers** the agency uses are switched on in settings, and that the notice names them.

# Glossary

**Application.** One person's path through one job. It groups the sessions, one per stage.

**Assisted.** A review mode where raters see AI numbers up front. An administrator turns it on per job.

**Audit log.** A server-written list of who did what. It holds 45 kinds of action.

**Band.** A label for an average score: strong, solid, mixed or limited.

**Competency.** A skill or trait the guide scores, such as problem solving. It has a weight and a rubric.

**Core question.** A question asked in the guide's exact words.

**Demo mode.** A mode with a template guide, a scripted interviewer and heuristic scores, for trying the product without an AI key. Off in production unless enabled.

**Degraded.** A session where the model failed twice and the scripted interviewer took over.

**Gated.** A stage mode where the next stage exists only after a recruiter advances the candidate.

**Integrity flag.** A record of something the browser saw, such as leaving the tab. It never changes a score.

**Notice version.** The string saved with a candidate to show which privacy notice they agreed to.

**Probe.** A single follow-up question when an answer is thin.

**Purge date.** The day a row is erased if nothing erases it sooner.

**Rate first.** The default review mode. A rater scores every competency before AI numbers are shown.

**Receipt.** A signed proof that the server transcribed a given piece of speech.

**Retention period.** The number of days data is kept after an interview.

**Session.** One sitting of one stage. It is one row in the candidates table.

**Stage.** One step of a multi-stage application, either an AI interview or a meeting.

**Tombstone.** What remains after erasure: an id, dates and a decision, with no name or content.
