# Interviewer — build plan

AI-led video interviews for a single recruitment agency. The AI interviews and
prepares evidence; a human recruiter makes every decision.

## Provider choices

| Concern | Choice | Reason |
| --- | --- | --- |
| Framework | Next.js 16 App Router, TypeScript, Tailwind 4 | Required stack; one deployable unit. |
| Text models | Claude API first (official `@anthropic-ai/sdk`, per the instruction to prioritise it); Vercel AI Gateway second (AI SDK 7, `"provider/model"` strings); scripted demo third | `lib/llm.ts` picks the first backend with credentials. Gateway slugs taken from its public `/v1/models` catalogue. |
| Interview model | `claude-opus-5-5` at low effort (env `CLAUDE_INTERVIEW_MODEL`; gateway: `GATEWAY_INTERVIEW_MODEL`, default `anthropic/claude-opus-5.5`) | Streamed turn by turn; the stable part of the prompt is cached. `claude-haiku-5-5` is a documented lower-latency option. |
| Guide + report model | `claude-opus-5-5` (env `CLAUDE_ANALYSIS_MODEL`; gateway: `GATEWAY_ANALYSIS_MODEL`) | Structured output validated with zod. |
| Database | SQLite through Drizzle + `@libsql/client` | Local file today; point `DATABASE_URL` at hosted libSQL later. |
| Auth | Own implementation: scrypt hash in env + HMAC-signed cookie (Node `crypto`) | One recruiter, no sign-up; avoids a dependency. |
| STT | Browser Web Speech API (streaming, interim captions); server fallback `transcribe()` via gateway (`STT_MODEL`, default `openai/gpt-4o-mini-transcribe`) | Zero-key default that streams; server path for browsers without Web Speech. |
| TTS | `generateSpeech()` via gateway (`TTS_MODEL`, default `openai/tts-1`); fallback browser `speechSynthesis` | Server audio can be analysed for lip sync; fallback needs no key. |
| Avatar (hosted) | Simli (audio-driven, free tier of 50 min/month at the time of checking); REST + WebSocket + native WebRTC, no npm package | Behind `AvatarProvider`, selected by `AVATAR_PROVIDER=hosted`. Needs server TTS, so it also needs `AI_GATEWAY_API_KEY`. Falls back to the local portrait if it fails. |
| Avatar (local) | SVG portrait animated from a Web Audio `AnalyserNode` | Zero dependency; the app fully works with it alone. |
| No-key mode | Scripted interviewer + heuristic scoring, with visible banners | Whole flow is testable without any account. |

## File tree

```
drizzle/                     generated SQL migrations
scripts/hash-password.mjs    prints RECRUITER_PASSWORD_HASH
src/proxy.ts                 redirects unauthenticated /dashboard requests
src/app/
  login/                     recruiter login
  dashboard/                 protected area
    page.tsx                 jobs overview
    jobs/new/                new job form -> guide generation
    jobs/[id]/               guide editor, publish, invites
    jobs/[id]/compare/       comparison table (+ CSV export route)
    candidates/[id]/         review page: scorecard, transcript, decision
    settings/                branding, retention
    audit/                   audit log
  i/[token]/                 candidate lobby -> meeting room -> closing
  api/
    interview/{start,turn,state,events,heartbeat,end}/
    tts/  stt/  avatar/session/
    jobs/[id]/export/        CSV
    logo/                    serves the uploaded logo
src/lib/
  env.ts                     capability detection (never exposes secrets)
  db/{schema,index}.ts       Drizzle schema, lazy client + migrations
  auth.ts                    password verify, session cookie
  guide/{schema,generate,mock}.ts
  invite.ts                  token create / hash / consume (single-use, expiring)
  interview/{state,engine,prompt,mock,session}.ts
  report/{schema,generate,mock,metrics,verify}.ts
  audit.ts  retention.ts  csv.ts  ats.ts  branding.ts
  voice/{stt,speaker}.ts     browser STT engines, TTS playback queue
  avatar/{types,local,hosted,index}.ts
src/components/              UI (recruiter + candidate)
tests/                       vitest: guide schema, report schema, invite tokens, engine
```

## Data model

- `settings` (single row): agencyName, logo (data URL), accentColor, retentionDays (default 30).
- `jobs`: title, description, seniority, lengthMinutes (15/30/45), language, status (draft/published), guide (JSON, zod-validated).
- `candidates`: jobId, name, email, tokenHash, tokenExpiresAt, tokenConsumedAt, sessionHash, status (invited/started/completed), consentAt, mode (voice/text), startedAt, lastSeenAt, pausedMs, completedAt, endedReason, state (JSON), decision (shortlist/hold/reject), decisionAt, decisionBy, note, reviewerScores (JSON), purgeAfter, deletedAt. `expired` is derived from tokenExpiresAt.
- `turns`: candidateId, seq, role (interviewer/candidate), roundId, text, tMs, durationMs.
- `integrity_events`: candidateId, type (tab_blur/paste/long_silence/camera_off/connection_lost), tMs, detail.
- `reports`: candidateId, report (JSON), source (model slug or `heuristic`), createdAt.
- `audit_log`: actor, action, candidateId, jobId, detail, createdAt.

No video or audio is stored anywhere. Server STT audio is held in memory only for the transcription request.

## Interface contracts

```ts
// Guide (lib/guide/schema.ts)
type Guide = { rounds: Round[] };
type Round = { id; type: 'intro'|'behavioral'|'technical'|'situational'|'candidate_questions'|'wrap_up';
               title; goal; minutes; questions: string[] /* 3-6 */; competencies: Competency[] };
type Competency = { id; name; description; weight /* 1-5 */; rubric: { low; mid; high } /* anchors for 1, 3, 5 */ };

// Interview turn (POST /api/interview/turn) -> NDJSON stream
// request  { kind: 'answer', text, durationMs?, source: 'voice'|'text' } | { kind: 'continue' }
// response {"t":"d","v":"text delta"}* then {"t":"end","state":PublicState}

// Report (lib/report/schema.ts)
type Report = { summary; competencies: { competencyId; score: 1..5 | null; rationale;
                evidence: { quote; verified; turnSeq? }[] /* 1-2 */ }[]; strengths: string[]; gaps: string[] };
// The recommendation band is computed in code from weighted scores, not written by the model.

// Avatar (lib/avatar/types.ts)
interface AvatarProvider {
  readonly kind: 'local' | 'hosted';
  mount(el: HTMLElement): Promise<void>;
  setState(s: 'idle'|'listening'|'thinking'|'speaking'): void;
  /** Speak one sentence; resolves when it has finished playing. */
  speak(input: { text: string; audio?: ArrayBuffer }): Promise<void>;
  interrupt(): void;
  destroy(): void;
}

// ATS stub (lib/ats.ts)
function exportCandidate(payload: CandidateExport): Promise<{ ok: false; reason: 'not_configured' }>;
```

## Rules built into the code

- Round movement is decided by the server state machine (time budget, question count); the model may only request `stay`, `advance` or `end`.
- Scoring input is transcript text only. Integrity events and delivery metrics never reach the scoring prompt and are not part of the band.
- Evidence quotes are checked against the transcript; anything not found verbatim is labelled as unverified.
- No code path changes `decision` except the recruiter's authenticated action.

## Build order

1. Data model + guide generation  2. Text-mode interview loop  3. Scorecard + review page
4. Lobby + meeting room UI  5. Voice pipeline  6. Avatar providers
7. Branding, comparison, export, audit log  8. Tests, docs, end-to-end check

## Hardening pass (11 Dec 2026)

Six independent reviews (end-to-end QA, security, accessibility, reliability, privacy, UX) tested the build, the findings were fixed, and three of them re-tested the fixed build. Their reports are in `.mission/prod-ready/reports/` (`*-wave2.md` for the re-tests).

Still open after the re-tests:
- Accessibility: guide-editor focus after publish, save/delete confirmations not announced, reconnect overlay does not cover the answer box, tooltips-only hints, cramped room at 320×256, no extra-time setting.
- Security: without `TRUSTED_PROXY_HOPS`, 30 wrong passwords in 10 minutes lock sign-in for everyone; heartbeat endpoint has no rate limit.
- Reliability: about 1 in 10 connections reset when 150 candidates arrive in the same instant; the Dockerfile is unbuilt.
- Product decisions not taken: multi-user accounts and roles, email delivery, hosted database, decision reasons and report history, cross-job review queue, bulk invites.
- Never exercised: real model calls, speech, hosted avatar (no keys).

## Change of scope (13 Dec 2026)

At the owner's request, candidates can no longer type their answers: interviews are voice only. This replaces the brief's "text-only option" and "text fallback". Typed answers remain only as an adjustment a recruiter grants per candidate ("Allow typed answers" on the link), which is also what the automated end-to-end tests use.
