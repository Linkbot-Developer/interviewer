# Plan: interview recording, stored and played beside the transcript

**Status: phases 1–8 built and approved by legal (2026-12-16). Since 2026-12-17 every AI interview is recorded wherever the server is ready (`recordingReadiness()`), with no per-job switch, and the whole interview is also stored as one MP4 (`src/lib/recording/whole.ts`).** Checked by unit tests (`tests/sysdesign/recording.test.ts`) and an end-to-end run in Chrome (`RECORDING_E2E=1`, `e2e/recording.spec.ts`). Still open: whether blind second raters should receive the video at all (today the page hides it, but the bytes reach the browser). Decided on 2026-12-16:

| Question | Decision |
|---|---|
| What is recorded | The candidate's camera and microphone, plus the AI interviewer's voice, every time. No screen sharing. |
| Where it is stored | Private Vercel Blob at first; moved to a private Cloudflare R2 bucket on 2026-12-16 (`R2Store` in `src/lib/recording/store.ts`, browser uploads by a signed link for one path, type and size). A local-disk driver for Docker and development uses the same interface. The Blob notes below are kept as the record of the original build. |
| Consent | Every AI interview on a ready server (a per-job setting, off by default, until 2026-12-17). The candidate notice says the session is recorded, and joining means agreeing. |
| Retention | The same as the transcript. Erased with the candidate, on withdrawal, and on the retention date. |

**Gate.** `COMPLIANCE.md` ("Changes that need a review first") forbids shipping stored video without legal review and an updated candidate notice. Phase 2 bumps the notice. The feature stays off on every job until someone records sign-off in the `COMPLIANCE.md` change record.

---

## 1. Spike results: the limits and how each is closed

The spike lives in the session scratchpad (`spike/capture.html`, `run.mjs`, `analyze.mjs`, `build-playlist.mjs`, `play.mjs`). It ran in Chrome (system build), Firefox and WebKit (Playwright 1.66 builds) with fake camera and mic. Interviewer voices were known tones at known times, so it could measure whether each voice landed in the file, and when.

| Limit found during research | Fix | Proven by the spike |
|---|---|---|
| **The interviewer's voice over WebRTC** (hosted avatar) is silent in WebKit's Web Audio. | Never record the remote track. The client already holds the decoded TTS audio it sends to the avatar, so it mixes that buffer into the recording in every avatar mode. | The buffer path captured the voice at the right time in **Chrome, Firefox and WebKit**. The WebRTC path worked in Chrome and Firefox and was silent in WebKit. |
| **Browser speech fallback** (`speechSynthesis`) cannot be captured. | (1) A job that records requires server TTS, and the toggle is disabled without it. (2) The client retries a failed TTS fetch twice before falling back. (3) Any interviewer line that still was not mixed (a fallback, a decode error, a silent turn) is filled in on the server: synthesised with server TTS and mixed into that piece at its exact offset. Video is copied; only the audio is re-encoded. | Mixing a 4 s line into a 2-minute piece at 45 s took **0.54 s**. |
| **Raw browser files cannot be seeked.** WebM from Firefox has no duration; fragmented MP4 has a zero duration in `moov`. | Each piece is converted **on its own as soon as it is uploaded**, into HLS fragmented MP4. Pieces are joined by a playlist, never into one large file. | Firefox pieces had no container duration, confirmed. After conversion every piece reported its duration and seeked. |
| **One large ffmpeg job might exceed a Function's time or `/tmp`.** | There is no large job. Each server task handles one piece of about 10 MB. | On a realistic 2-minute 640×360 piece at 600 kbps: MP4 remux **0.07 s**; WebM (Firefox) to H.264 transcode **1.9 s**, or **5.6 s on one core**. |
| **Mixed formats in one interview** (a rejoin in another browser; Firefox gives VP8/Opus, the others H.264/AAC). | Every piece becomes H.264/AAC fragmented MP4. The playlist puts `EXT-X-DISCONTINUITY` and that piece's own `EXT-X-MAP` between pieces. | A playlist of a Chrome piece, then a Firefox piece, then a WebKit piece played and seeked into each piece, forwards and backwards, in **all three browsers**. No errors. |
| **Number of stored objects.** | `-hls_flags single_file`: one object per piece, and the playlist addresses it with `EXT-X-BYTERANGE`. The playback route passes Range requests through. | Same three-browser pass. **35 Range requests** served, every seek advanced. |
| **Player support.** | Native HLS where `canPlayType('application/vnd.apple.mpegurl')` says yes: current Chrome and Safari, checked. `hls.js` (1.7.5, `enableWorker: false`, so the CSP needs no `worker-src`) otherwise, which in practice means Firefox. | Chrome native, Firefox through hls.js, WebKit native. |
| **The capture path in each browser.** | Prefer MP4 (`avc1,mp4a.40.2`), fall back to WebM. Set the bitrate explicitly. | Chrome and WebKit chose `video/mp4;codecs=avc1,mp4a.40.2`; Firefox chose `video/webm;codecs=vp8,opus`. All three recorded 640×360 video and both voices. |

**Lining pieces up in time.** WebKit's first piece was about 0.25 s shorter than the time between start and stop: it drops the first frames. So a piece is placed on the timeline by its **end** (`stop` arrives without delay), with `start = end − duration`. The spike's tones then land within the 0.25 s measuring window everywhere.

**Still to prove** (the remaining Phase 0 work):
- Real Safari on macOS 26 and iOS 26. Playwright's WebKit build is not Safari.
- A real Simli session.
- `ffmpeg-static` inside a deployed Vercel Function, and the cold-start cost of the ~75 MB binary.

Real Safari can run the same spike through `safaridriver`. That needs "Allow Remote Automation" turned on in Safari's Develop menu, which the owner has to do.

## 2. What exists today

- `room.tsx` opens one `getUserMedia` stream (640×360 plus audio) and one `AudioContext`. The recorder reuses both: no new prompt and no second capture. A second capture would mute the first on iOS.
- `avatar/local.ts` plays TTS as `AudioBufferSource → analyser → speakers`, and falls back to `speechSynthesis` when there is no audio or decoding fails. `avatar/hosted.ts` (Simli) converts the same TTS bytes with `toPcm16k` and plays Simli's voice from a WebRTC track.
- `turns.tMs` counts *active* time (connection drops are taken out), and turns have no wall-clock timestamp. Matching by `tMs` would drift after a drop, so this plan adds a server timestamp.
- Storage: SQLite or Turso, no object storage. CSP: `media-src 'self' blob: data:`; `connect-src 'self'` plus Simli.
- The notice (`notice-parts.tsx:22`) says: "We do not save your video or audio." It must become conditional.
- Erasure (`retention.ts`, `erasure-sweep.ts`) and the export cover rows only.

## 3. Architecture

```
Candidate browser                                       Server                                                   Vercel Blob (private)
room stream: camera ─────────────────────┐
AudioContext: mic ──────────┐            │
TTS buffer (every avatar) ──┴─ mix dest ─┴─ MediaRecorder, a new piece every 120 s (and on rejoin, camera loss, iOS background)
                                             │
                                             ├─ POST recording/piece        → row, server time
                                             ├─ upload() with a token from recording/upload ───────────────────────→ rec/{cid}/raw/{pieceId}
                                             └─ POST recording/complete     → head() check, then after():
                                                                               processPiece: ffmpeg → HLS fMP4 single file ─→ rec/{cid}/{pieceId}.m4s
                                                                               fill in unmixed interviewer lines (TTS + amix)
                                                                               store its EXTINF/BYTERANGE/MAP lines; delete raw
Review page
  <RecordingPlayer>  GET /api/candidates/[id]/recording/index.m3u8   (playlist built from rows; segment URIs point at our route)
                     GET /api/candidates/[id]/recording/[pieceId]    (signed in, audited, Range passed through to get())
  <Transcript>       a turn's clock seeks the player; playback outlines the current turn
```

There is no finalize step. When the interview ends, the last piece is processed like the others. Maintenance retries any piece stuck unprocessed and re-runs the voice fill-in if TTS was down.

## 4. Data model (one Drizzle migration)

| Change | Purpose |
|---|---|
| `jobs.record_session` boolean, default false | The per-job setting. Retired on 2026-12-17: kept, never read. |
| `candidates.recording` text enum: `off`, `on`, `audio_only`; frozen at Join | What this candidate agreed to. |
| `turns.at` timestamp (server clock), nullable | Lines turns up with the video. Older rows fall back to `tMs`. |
| New table `recording_pieces`: `id`, `candidate_id`, `seq`, `raw_path`, `path`, `mime`, `started_at`, `ended_at` (server clock, `started_at` = `ended_at − duration`), `duration_ms`, `bytes`, `has_video`, `playlist` (json: its MAP, EXTINF and BYTERANGE lines), `unmixed` (json: interviewer turn seqs and offsets to fill in), `state` (`open`, `uploaded`, `ready`, `lost`, `failed`), `attempts` | The pieces, and the work still to do on each. |
| New table `blob_deletions`: `path`, `reason`, `attempts`, `next_at` | Erasure never waits on the storage provider. Maintenance retries the deletes. |

**From transcript time to playlist time.**
- Find the piece whose `[started_at, ended_at]` contains `turn.at`. For a spoken answer, use `turn.at − durationMs`, so the seek lands at the start of the answer.
- Playlist time = the sum of the durations of the `ready` pieces before it, plus `turn.at − piece.started_at`.
- A turn that falls in a gap seeks to the start of the next piece. The gap is shown on the timeline.

## 5. Phases

### Phase 0: spike (finish the remaining part, about ½ day)

- [x] Capture video plus both voices in Chrome, Firefox and WebKit.
- [x] Per-piece conversion timings; voice fill-in.
- [x] A mixed-browser playlist plays and seeks in all three, with one file per piece and Range requests.
- [ ] Real Safari on macOS and iOS (`safaridriver`); a real Simli session; `ffmpeg-static` on a deployed Function.
- [ ] Create the private Blob store (`vercel blob create-store interviewer-recordings --access private`) and check OIDC in preview and production.

### Phase 1: storage layer

- `src/lib/recording/store.ts`: a `RecordingStore` interface with `uploadToken()`, `head()`, `read(path, range)`, `write(path, file)`, `delete(paths)` and `list(prefix)`.
- `BlobStore` uses `@vercel/blob` 2.9. `DiskStore` writes under `data/recordings/` for Docker and development. In production it needs `RECORDING_STORE=disk`.
- `env.ts`: a `recordingBackend()` capability. The job toggle is available only when a store, server TTS and ffmpeg are all present. Setup notes explain whichever is missing.

### Phase 2: consent, notice, setting

- A job editor toggle, "Record the interview (camera and voices)". Its help text gives the retention days and says candidates are told.
- Notice text in `wording.ts` and `notice-parts.tsx` depends on the setting. For example: "This interview is recorded: your camera, your voice and the interviewer's voice. The recording is kept with your transcript for N days and then deleted. Only the hiring team can watch it."
- The effective notice version includes the job's recording flag. Bump `NOTICE_VERSION`. `processors.ts` lists Vercel Blob when it is configured.
- A "camera off" adjustment means **audio only**, and the notice says so.
- The room shows a persistent "● Recording" label in text. It is announced once on Join.
- Update `COMPLIANCE.md`: the change record, plus "Session monitoring" and "Data retention".

### Phase 3: capture in the browser

`src/lib/recording/` (`recorder.ts`, `mixer.ts`, `mime.ts`), used by `room.tsx`:
- **Mixer.**
  - `dest = ctx.createMediaStreamDestination()`. The mic goes to `dest` only, never to the speakers.
  - `AvatarProvider` gains `onVoice(buffer: AudioBuffer, startAt: number)`. The local avatar calls it when it starts a source. The hosted avatar calls it when it sends audio to Simli, then plays the buffer into `dest` only.
  - Resume `ctx` before each piece and on `visibilitychange`.
- **Voice accounting.** Each interviewer turn reports whether it was mixed. When it was not (a fallback, a silent turn, a decode error), the client sends `{ turnSeq, offsetMs }` with the piece's completion.
- **Type:** the first that `isTypeSupported` accepts: `video/mp4;codecs=avc1,mp4a.40.2`, `video/mp4;codecs=avc1,opus`, `video/mp4`, `video/webm;codecs=vp9,opus`, `video/webm;codecs=vp8,opus`, `video/webm`. Bitrates: 600 kbps video, 96 kbps AAC or 64 kbps Opus. That is about 300 MB per hour.
- **Pieces.**
  - A new piece every 120 s (stop, then start). Also on camera `ended`, rejoin, and iOS `pagehide`/background.
  - Never `pause()` (Safari bugs). Timeslice 1 s; drop zero-size blobs.
- **Uploads.**
  - One at a time, with backoff.
  - Pending pieces are kept in IndexedDB until they are confirmed, so a reload recovers them.
  - Uploads wait while an answer is being sent to STT.
- **End.** "Saving the recording…" for up to 20 s while the last upload finishes. Anything left becomes a gap the review page names.
- **Failure.** If recording cannot start, the interview still goes ahead and the recruiter is told. The candidate is never blocked.

### Phase 4: server routes (candidate side)

All use the candidate session token, rate limits and audit.
- `POST /api/interview/recording/piece`: refuses when `recording` is `off`, the interview has ended (after a 10-minute grace period), or the data was erased. Returns `{ pieceId }`.
- `POST /api/interview/recording/upload`: `handleUpload`. `onBeforeGenerateToken` checks that `clientPayload.pieceId` belongs to this candidate and is `open`. It fixes:
  - the pathname `rec/{cid}/raw/{pieceId}`
  - `allowedContentTypes`
  - `maximumSizeInBytes` of 40 MB
  - `validUntil` now plus 10 min
  - `ttlDays` of the retention days plus 30, as a safety net
- `POST /api/interview/recording/complete`: `head()` checks the size and type. It stores `ended_at` (server time) and `unmixed`, then schedules `processPiece` with `after()`.

### Phase 5: processing and playback (server)

- **`processPiece(pieceId)`:**
  1. Download the raw piece.
  2. Run ffmpeg: copy MP4/H.264 or transcode WebM to H.264/AAC, plus an `amix` of the filled-in lines synthesised by `src/lib/voice` TTS. Output `-f hls -hls_segment_type fmp4 -hls_flags single_file -hls_time 6`.
  3. Upload the piece file. Store its playlist lines and duration. Delete the raw file.
  - It is idempotent. Failures are retried by maintenance, and after 5 attempts the piece is marked `failed`.
  - Packaging: `ffmpeg-static` on Vercel, `apt install ffmpeg` in the `Dockerfile`.
- **`GET /api/candidates/[id]/recording/index.m3u8`:**
  - Requires a signed-in recruiter and returns 404 for an erased, withdrawn or stage-erased candidate.
  - Built from the `ready` pieces, with each segment URI pointing at the piece route. `Cache-Control: private, no-store`.
- **`GET /api/candidates/[id]/recording/[pieceId]`:** the same checks. It forwards `Range` to `get(path, { access: 'private', headers })` and returns 206 with `Content-Range`. It writes the audit row `recording_viewed`, at most one per recruiter per candidate per day.
- **`GET .../recording/captions.vtt`:** WebVTT built from the transcript and placed on the playlist timeline.
- **CSP:**
  - `media-src 'self' blob:` already covers native HLS and hls.js (MSE `blob:` URLs).
  - `connect-src` gains the Blob upload host, for the candidate pages only.

### Phase 6: review page

`src/components/review/recording-player.tsx`:
- Native HLS when supported, otherwise a lazily loaded `hls.js` with `enableWorker: false`. That is one new dependency, loaded only on review pages.
- **Layout.** Sticky in the `ui-main-aside` column next to the transcript. Above the transcript on narrow screens, folding into a mini bar when scrolled.
- **Transcript ↔ video.**
  - Each turn's clock becomes "Play from 12:04".
  - During playback the current turn is outlined and scrolled into view. A recruiter scroll pauses following, and a "Follow the video" toggle turns it back on.
- **Timeline.**
  - Activity-event markers you can jump to.
  - Gaps as hatched spans ("Not recorded: 2 min, connection lost").
  - Filled-in voice lines marked "Interviewer voice recreated from the transcript". The candidate heard the browser's voice at that moment, and the review page says so.
- **Controls.** Speed 1×, 1.25×, 1.5×, 2×. Captions. Everything works from the keyboard.
- **States:** the job does not record; recording in progress; being prepared; partial (gaps listed); audio only; failed (the transcript is still complete); erased.

### Phase 7: retention, erasure, export

- `deleteCandidateData` and `eraseApplication`: after the database batch, add every `raw_path` and `path`, plus `list("rec/{cid}/")`, to `blob_deletions`, then try at once. Maintenance retries failures, and erasure is never blocked.
- `sweepErasedOrphans`: lists `rec/{cid}/` for tombstoned candidates, which catches a piece uploaded with a token issued before erasure.
- Retention purge, withdrawal and stage-only erasure use the same path. `ttlDays` is the last line of defence.
- **Export:**
  - The JSON packet lists the pieces and gaps.
  - An audited "Download recording" button on the review page runs ffmpeg concat on demand and streams one MP4. It is the only whole-file operation, and it runs only when someone asks.
  - Replaced on 2026-12-17: the whole interview is joined once, when it has ended, into `rec/{cid}/interview-<digest>.mp4` (`saveWhole` in `src/lib/recording/whole.ts`). The name is a digest of the ready pieces it holds, so a file under the current name is complete and current. No database row is needed, and a run that stopped partway leaves nothing under that name. ffmpeg reads the pieces through a loopback server that streams byte ranges from the store, so only the output is written to temporary disk. Pieces with the same codec setup are copied (concat demuxer, `-c copy -movflags +faststart`). Pieces that differ are converted to one setup. The download serves the stored file and makes it first if it is missing. Erasure deletes it with the pieces.
- `ops/backup.sh` notes: blobs are not in the SQLite backup.

### Phase 8: tests

- **Unit:**
  - type choice
  - turn → playlist-time mapping, with gaps, old rows without `at`, and spoken-answer offsets
  - the playlist builder (DISCONTINUITY, MAP and BYTERANGE carried over)
  - token checks: someone else's piece, wrong path, oversize, erased, ended, `off`
  - erasure queues blob deletes
  - the sweep deletes late pieces
- **Security:**
  - Candidate A cannot get a token for B.
  - The playlist and pieces require a recruiter.
  - An erased candidate returns 404.
  - A `pieceId` belonging to someone else returns 404.
- **E2E:** Playwright with fake devices, using the spike as the template. Run an interview in Chrome, Firefox and WebKit with `DiskStore` and real ffmpeg, then:
  - check that the review page plays and seeks from a turn
  - assert both voices with the Goertzel check from `analyze.mjs`
  - reload mid-interview and check the gap
- **Accessibility:** axe on the player, and keyboard-only seeking.

## 6. Rollout

1. Finish Phase 0: real Safari and iOS, Simli, deployed ffmpeg.
2. Ship phases 1–8 with the toggle disabled until `RECORDING_APPROVED_AT` is set. Legal sign-off sets it and writes the `COMPLIANCE.md` record.
3. One internal job: interviews on Chrome, Firefox, Safari and iPhone. Check sizes, gaps, seeking and both voices.
4. Real jobs.

## 7. Cost and capacity

- About 300 MB per interview hour, kept for the retention period. For example, 200 interviews a month of 40 minutes is about 40 GB a month for the retention window.
- Processing is small per piece: well under a second of Function time for Chrome and Safari candidates, up to about 6 s per 2 minutes for Firefox candidates.
- Playback goes through a Function, so it costs Fast Data Transfer per view.
- Check current Blob prices before turning it on.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Real Safari or iOS behaves differently from Playwright WebKit | Phase 0 run with `safaridriver` and on a phone before building the UI. |
| The candidate's upload competes with the live call | One upload at a time, paused during STT, a 600 kbps cap. Measured in rollout step 3. |
| iOS backgrounding drops tracks | A new piece on return; the gap is shown. |
| A filled-in voice differs from what the candidate heard | Marked on the timeline as recreated. Server TTS is required for recording jobs, so this only happens after a fetch fails twice. |
| Appearance bias from video | See decision 1. |
| A bearer link leaks | None are issued. Every byte goes through an authenticated, audited route. |
| A blob outlives erasure | The deletion queue, the sweep's prefix listing, and `ttlDays`. |

## 9. Decisions still open for the owner

1. **Blind second raters and video.** Recommendation: audio and captions only for a blind second rater. The first reviewer gets video, folded away behind "Watch the recording".
2. **Piece length.** 120 s: at most 2 minutes lost on a crash, about 30 objects per hour.
3. **Who signs off legally**, and whether the notice needs translating for non-English interviews.
4. **Turning on Safari remote automation** on a Mac and lending an iPhone for the Phase 0 check.

## 10. Files touched (expected)

- **New:**
  - `src/lib/recording/{store,blob-store,disk-store,recorder,mixer,mime,timeline,playlist,process}.ts`
  - `src/app/api/interview/recording/{piece,upload,complete}/route.ts`
  - `src/app/api/candidates/[id]/recording/{index.m3u8,[pieceId],captions.vtt}/route.ts`
  - `src/components/review/recording-player.tsx`
  - a migration
  - tests
- **Changed:**
  - `schema.ts`
  - `room.tsx`
  - `avatar/{types,local,hosted}.ts` (`onVoice`)
  - `lobby.tsx`, `wording.ts`, `notice-parts.tsx`
  - `env.ts`, `processors.ts`
  - `proxy.ts`
  - `interview/turn/route.ts` (`turns.at`), `interview/end/route.ts`
  - `retention.ts`, `erasure-sweep.ts`, `maintenance.ts`
  - export
  - the job editor
  - `candidates/[id]/page.tsx`, `transcript.tsx`
  - `Dockerfile`, `package.json` (`@vercel/blob`, `hls.js`, `ffmpeg-static`)
  - `COMPLIANCE.md`, `README.md`, `docs/design/system-design.md`

## 11. Effort

| Phase | Estimate |
|---|---|
| 0 Remaining spike | ½ day |
| 1–2 Storage, setting, notice | 2 days |
| 3 Capture | 2–3 days |
| 4–5 Routes, per-piece processing, playback routes | 2–3 days |
| 6 Review player | 2–3 days |
| 7 Erasure, export | 1–2 days |
| 8 Tests and cross-browser run | 2 days |
| **Total** | **about 2½ weeks for one engineer** |

## 12. Sources

- MediaRecorder spec: https://w3c.github.io/mediacapture-record/
- Chromium MP4 in MediaRecorder: https://groups.google.com/a/chromium.org/g/blink-dev/c/p1OMVj1FrMI
- WebKit, Safari 18.4: https://webkit.org/blog/16574/webkit-features-in-safari-18-4/
- Firefox MP4 recording: https://bugzilla.mozilla.org/show_bug.cgi?id=1631143
- addpipe, durations (May 2026): https://blog.addpipe.com/duration-in-mp4-files-produced-by-chrome-safari/ and https://blog.addpipe.com/duration-in-webm-videos-produced-by-chrome/
- addpipe, bitrates (April 2026): https://blog.addpipe.com/mediarecorder-video-bitrates/
- WebKit bugs: 301507, 258567, 261964, 243837, 179964, 204681, 230698, 244167
- `@vercel/blob@2.9.0` type definitions: `handleUpload`, `onBeforeGenerateToken`, `get` with headers, `ttlDays`
- `hls.js@1.7.5`; ffmpeg 8.1.1 (`-hls_flags single_file`, `-hls_segment_type fmp4`)
- Spike measurements: session scratchpad `spike/`, run 2026-12-16
