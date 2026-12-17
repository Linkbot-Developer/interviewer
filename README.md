# Interviewer

AI-led video interviews for a single recruitment agency. A recruiter pastes a job description and gets an editable interview guide. A candidate opens a private link and talks to an AI interviewer shown as a talking person. The recruiter then reads a scorecard backed by transcript quotes and decides.

**The AI never makes the hiring decision.** Every shortlist, hold or reject is a recruiter's click. See [COMPLIANCE.md](COMPLIANCE.md) before using this with real candidates, and [PLAN.md](PLAN.md) for the design.

## Setup

Requires Node.js 22+ and pnpm.

```bash
pnpm install
cp .env.example .env.local
pnpm hash-password "a long password"   # paste the output into RECRUITER_PASSWORD_HASH
openssl rand -hex 32                    # paste into SESSION_SECRET
pnpm dev
```

Set `RECRUITER_EMAIL`, then open http://localhost:3000 and sign in. The SQLite database is created at `data/interviewer.db` on first use; migrations in `drizzle/` run automatically.

The env login (RECRUITER_EMAIL, RECRUITER_PASSWORD_HASH) is the bootstrap administrator. Administrators add people on the Users page; each person signs in with their own email and password (at least 12 characters). RECRUITER_* and SESSION_SECRET must stay set: sign-in is gated on them.

With only those three variables set (outside a production build), the whole product works in **demo mode**: guides come from a template, the interviewer follows a script, and scores come from a simple heuristic. Banners say so on every affected screen. Add keys to turn on the real pieces.

## Environment variables

All names are in `.env.example`. Nothing is hardcoded and no secret is logged.

| Variable | Needed for | Default |
|---|---|---|
| `RECRUITER_EMAIL`, `RECRUITER_PASSWORD_HASH`, `SESSION_SECRET` | Recruiter login | none (login is disabled until set) |
| `DATABASE_URL`, `DATABASE_AUTH_TOKEN` | Hosted libSQL database | `file:./data/interviewer.db` |
| `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_PROFILE`) | Guides, interviewer and scorecards through the Claude API (first choice) | demo mode |
| `CLAUDE_INTERVIEW_MODEL`, `CLAUDE_ANALYSIS_MODEL` | Claude model ids | `claude-haiku-5-5` |
| `AI_GATEWAY_API_KEY` | Text models through Vercel AI Gateway when no Claude credential is set; server speech (TTS and STT); required for the hosted avatar | browser speech |
| `GATEWAY_INTERVIEW_MODEL`, `GATEWAY_ANALYSIS_MODEL` | Gateway model slugs | `anthropic/claude-haiku-5.5`, `anthropic/claude-opus-5.5` |
| `TTS_MODEL`, `TTS_VOICE`, `STT_MODEL` | Gateway speech models | `openai/tts-1`, `alloy`, `openai/gpt-4o-mini-transcribe` |
| `AVATAR_PROVIDER`, `HOSTED_AVATAR_API_KEY`, `HOSTED_AVATAR_ID` | Hosted avatar | `local` |
| `APP_URL` | Base URL in invite links | the request's origin |
| `INVITE_TTL_DAYS` | Invite link lifetime | `7` |
| `RECORDING_APPROVED_AT` | Date of the legal sign-off for interview recording. Until it is set, no job can record (see COMPLIANCE.md) | not set: recording off |
| `RECORDING_STORE` | `r2` (a private Cloudflare R2 bucket) or `disk` | R2 when the four `R2_*` values are set; disk outside production |
| `R2_ENDPOINT`, `R2_BUCKET` | The bucket's S3 endpoint (`https://<account id>.r2.cloudflarestorage.com`) and name. The bucket needs a CORS rule letting the app's origin `PUT` with `Content-Type`, and a lifecycle rule as a last resort (see COMPLIANCE.md) | not set |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | An R2 API token with Object Read & Write on that bucket only | not set |
| `RECORDING_DIR` | Folder for `RECORDING_STORE=disk` (use a volume) | `data/recordings` |
| `FFMPEG_PATH` | ffmpeg used to process recordings (the Docker image sets it) | the `ffmpeg-static` binary, then `ffmpeg` on the PATH |

### Claude API

Text generation goes to the Claude API first, using the official `@anthropic-ai/sdk`. To authenticate on your own machine, run `ant auth login` and set `ANTHROPIC_PROFILE` to the profile name, or set `ANTHROPIC_API_KEY`. The app decides whether Claude is available by looking for one of those three variables.

- Default model is `claude-haiku-5-5`, the cheapest current Claude model. The interviewer runs at low effort and streams. The system prompt and the transcript so far are cached, and the per-turn instruction is sent after them, so each turn pays full price only for about 160 new input tokens. For stronger scoring you can set `CLAUDE_ANALYSIS_MODEL=claude-opus-5-5` (about 40 times the price).
- Server-side refusal fallbacks are enabled (`fallbacks: "default"`). If a call still fails or is refused, that turn falls back to the scripted interviewer and the session is marked as degraded.
- The stable part of the interviewer prompt (rules, guide, job description) is marked for prompt caching.

## Switching avatar providers

The meeting room talks to an `AvatarProvider` interface (`src/lib/avatar/types.ts`). There are two implementations.

| `AVATAR_PROVIDER` | What you get | Needs |
|---|---|---|
| `local` (default) | An illustrated portrait whose mouth follows the speech audio. No third party. | nothing |
| `hosted` | A real-time talking-video avatar from [Simli](https://docs.simli.com). | `HOSTED_AVATAR_API_KEY`, `HOSTED_AVATAR_ID`, and `AI_GATEWAY_API_KEY` |

The hosted avatar is driven by audio, so it needs server TTS, which is why the gateway key is required. If any of the three is missing, or Simli fails to connect or drops mid-interview, the app shows a banner and uses the local portrait. Simli was chosen because it had a free tier (50 minutes a month when checked), takes raw audio, and works with plain WebSocket and WebRTC, so it adds no dependency. Check its current pricing before relying on it. The owner's decision (2026-12-14) is to use the local portrait until a data-processing agreement with Simli is signed; the hosted avatar is used only when `AVATAR_PROVIDER` is set to `hosted`.

To add another provider, implement `AvatarProvider` and select it in `src/lib/avatar/index.ts`.

## How the interviewer asks questions

In intro, behavioral, technical and situational rounds the questions come from the guide: they are asked word for word, in order, without a model; the model only writes greetings, follow-up probes and answers about the role. Each question can be marked must-ask and given a time budget.

## Review

Every completed interview gets an AI assessment: a fit for the role, a summary, strengths, concerns, and a score with quotes for each competency. The review page shows it in one "Assessment" panel beside the transcript, with the reviewer's own 1 to 5 score on each competency. The decision stays with a person.

Each job has a review mode, which an administrator sets on the job page. In Rate first, the default, a reviewer scores every competency before the AI's assessment opens for them. In Assisted, it shows from the start. `aiAccess` in `src/lib/review/visibility.ts` is the one rule for the review page, the compare page and the downloads. About 20% of interviews are drawn for a blind second rating by a different person. Admins can download an agreement report (`/api/review/agreement`).

## How voice works

Candidate speech → speech-to-text → streamed model reply → text-to-speech → avatar.

- **Speech-to-text:** the browser's Web Speech API where available (Chrome, Edge, Safari), with live captions as the candidate talks. Otherwise, with a gateway key, each answer is recorded and transcribed on the server after the candidate stops speaking. Otherwise the candidate types.
- **Text-to-speech:** the gateway when a key is set, else the browser's built-in voice.
- **Interviews are voice only.** Candidates answer out loud and cannot type. A recruiter can tick "Allow typed answers" when creating one candidate's link, as an adjustment for someone who cannot answer by speaking; only then does the lobby offer text-only mode and the room a "Type instead" control. The server refuses text mode and typed answers for everyone else. Limit: the browser turns speech into text, so the server cannot prove an answer was spoken; a candidate who rewrites the page's requests could still submit text labelled as voice.
- **Session signals for the recruiter:** tab and window switches with time away, how many characters were typed on the page outside an answer box (a count, not the text), pastes, copies, shortcuts, extra screens, long silences, camera off and connection drops, as counts plus a timeline on the review page and in the candidate data export. The names of other tabs and of running applications are not available to any website and are not collected.
- **No working microphone, or a browser without speech recognition** (for example Firefox): the candidate cannot take the interview there and is told to switch browser, fix the microphone, or ask the recruiter for an adjustment.

Note that in Chrome the Web Speech API sends audio to Google for recognition. Set a gateway key and disclose your speech vendor if that matters to you.

## Tests and checks

```bash
pnpm test        # guide schema, report schema, invite expiry and single use, interview engine
pnpm typecheck
pnpm build
```

## What is stored

Candidate name and email, transcripts with timestamps and per-answer speaking time, scores, integrity events, recruiter decisions, notes and reviewer scores, session heartbeat times, and an audit log. No video and no audio, unless interview recording is approved and set up (COMPLIANCE.md, "Interview recording"). Every AI interview is then recorded, kept as long as the transcript and deleted with it. Candidate data is deleted automatically after the retention period in Settings (default 30 days; lowering it also brings forward deletion dates already set, never later, while raising it affects only new interviews); a recruiter can delete one candidate's data from the review page, and a candidate can delete their own from the interview.

## Running in production

- **A model key is required.** In a production build without `ANTHROPIC_API_KEY` or `AI_GATEWAY_API_KEY`, invites and interviews are switched off and the dashboard says so. `ALLOW_DEMO_MODE=true` re-enables the scripted demo.
- **Set `APP_URL`** to the public address, and a `SESSION_SECRET` of 32 characters or more. Add a contact for candidate data requests in Settings; invites are refused without one.
- **Maintenance** (closing stale interviews, retention deletion): a daily scheduled run (`vercel.json`) is the floor. In addition, while people use the app, maintenance runs at most once every 5 minutes: candidate traffic (and the `/api/health` check) closes abandoned interviews, retries calendar cancellations and clears expired rows; signed-in recruiter traffic runs the retention purge. Maintenance never calls the AI model: the assessment is written only when a reviewer clicks "Show AI assessment". Nothing runs while nobody uses the app, so on an idle system the daily run decides how late these are. A long-running local server also keeps its 60-second timer. Set `CRON_SECRET`; the scheduled call sends `Authorization: Bearer <secret>`.
- **Health check:** `GET /api/health` returns 200 when the database answers, 503 otherwise.
- **Behind a proxy**, set `TRUSTED_PROXY_HOPS` so rate limits use the real client address.
- **Sign-in lock-out:** a browser that has signed in successfully keeps a "known device" marker (cookie `rec_device`, 180 days, grants no access) and gets its own budget of 10 attempts per 10 minutes. A flood of wrong passwords from elsewhere uses up the shared budget but cannot lock that browser out. A browser that has never signed in is still subject to the shared budget, so set `TRUSTED_PROXY_HOPS` in production.
- **Extra time:** when creating a link you can give a candidate 25%, 50% or 100% extra time. It lengthens every round, the total, and the pause before a silence is noted. The AI assessment is not told.
- **Database:** the local SQLite file suits one server instance. For more than one instance, point `DATABASE_URL` at a hosted libSQL database.
- **Limits per interview:** one answer is processed at a time, 80 answers at most, and speech and avatar use is capped, so a leaked link cannot run up provider costs.
- **Releases that change candidate notices:** deploy when no candidate is in the lobby. The AI interview stores the notice version at Join, and the server refuses a start or meeting consent that does not carry the current version. `REVIEW_PAGES_LIVE_AT` (`src/lib/review/visibility.ts`) is set to the deploy of the new review pages; ratings saved before it never count toward agreement figures.
- **Back-ups:** `ops/backup.sh [db-file] [backup-dir]` makes a consistent copy of the live SQLite file and removes copies older than `KEEP_DAYS` (default 14). To restore, stop the server, replace the database file (and delete its `-wal` and `-shm` files) with a copy, and start again. Back-ups hold candidate data and are not touched by deletion, so keep them shorter than your retention period.
- **Container:** a `Dockerfile` is included (one process, database on a volume at `/app/data`). It has not been built or run as part of this project's checks.
- **Bursts:** one process served 150 interviews at once correctly. When 150 candidates connected in the same instant, 12 to 14 connections were reset; with 120 at once, or 150 spread over one second, none were. The measured cause is the operating system's queue of waiting connections (128 on the test machine), not the application. For large simultaneous starts, raise it (`net.core.somaxconn` on Linux, `kern.ipc.somaxconn` on macOS) or put a reverse proxy or load balancer in front.
- **Recovery:** an interview cut short by a lost connection can be reopened from the review page, which issues a new link and keeps the answers so far.

## Calendars and meeting platforms

Optional, off until configured. See [docs/meetings.md](docs/meetings.md) for admin steps.
- **Calendar invitations** for AI interviews through Lark Calendar, Google Calendar or Outlook / Microsoft 365: the invitation's meeting link is the candidate's private link.
- **Human-led interviews** on Lark Meetings, Microsoft Teams, Google Meet or Zoom: the candidate agrees on their private link first; afterwards the recruiter fetches the transcript (or uploads the exported .vtt/.srt/.txt) and picks which speaker is the candidate; the usual transcript-only scorecard follows.
- Nothing joins a meeting, starts a recording or downloads audio or video. Anna cannot join meetings on these platforms (no official API; see the research in `.mission/meetings/reports/`).

## Not included

Multi-tenancy, sign-up, billing, email sending, and ATS integration. `src/lib/ats.ts` has a typed `exportCandidate()` stub to build on.

## Known limitations

- One recruiter account, from environment variables. Rate limits are stored in the database and shared between processes (the heartbeat limit is the one exception: in memory, per process).
- The interface text is English. The interview language is set per job and applies to the model, speech recognition and speech synthesis; the scripted demo interviewer speaks English only.
- Server speech-to-text works per answer, not as a live stream, so there are no interim captions on that path.
- A guide is locked once published. Revert to draft to edit it.
- The logo is stored in the database as a data URL (300 KB limit).
- A dropped connection resumes automatically within two minutes, in the same browser. After that the interview is closed and the recruiter must issue a new link.
