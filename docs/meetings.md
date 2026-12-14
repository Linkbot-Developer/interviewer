# Calendars and meeting platforms

Interviewer connects to Lark, Google Workspace, Microsoft 365 / Teams and Zoom in two ways. Both are optional and off until configured. Research with sources: `.mission/meetings/reports/` (lark.md, meet-zoom.md, teams.md).

| | Lark | Google | Microsoft | Zoom |
|---|---|---|---|---|
| **Calendar invitation for an AI interview** (the meeting link is the candidate's private link) | Lark Calendar | Google Calendar | Outlook / Microsoft 365 | not offered (Zoom has no calendar API for this) |
| **Human-led interview, transcript imported** | Lark Meetings via Minutes (Pro/Enterprise, cloud recording) | Google Meet (legal review first, see below) | Microsoft Teams | Zoom (AI Companion transcript or cloud recording) |
| **Upload of an exported transcript file** (.vtt, .srt, .txt; no platform setup) | yes | yes | yes | yes |
| Anna joining the meeting as a participant | no official API | no (Meet Media API shuts down 2027-01-15) | preview only (ACS interop) | not allowed for bots by Zoom's SDK policy |

Nothing in this product joins a meeting, starts a recording, or downloads audio or video.

## 1. Calendar invitations (AI interviews)

Settings → *Calendar and meeting platforms* → choose the calendar. When you create a link with a date and time, the candidate gets an invitation from that calendar. Its meeting link is the candidate's private link; the AI notice and consent are on the page it opens. If the calendar call fails, the link is still shown so you can send it yourself. A new link for an unused invite updates the invitation; deleting a candidate (or retention expiry) cancels it; if the calendar is down at that moment, the daily maintenance job retries until it succeeds.

Owner of the invitations: `CALENDAR_ORGANIZER_EMAIL` (defaults to `RECRUITER_EMAIL`).

### Lark Calendar
1. https://open.larksuite.com/app → Create custom app (Feishu tenants: open.feishu.cn, and set `LARK_API_BASE=https://open.feishu.cn`).
2. Credentials → put App ID and App Secret in `LARK_APP_ID`, `LARK_APP_SECRET`.
3. Add capabilities → Bot.
4. Permissions: `calendar:calendar` (or `calendar:calendar.event:create`, `:update`, `:delete`), `calendar:calendar:readonly`, `contact:user.id:readonly`.
5. Availability: limit the app to the recruiting team. Create a version, submit, and approve it in the Lark Admin Console.
6. The organizer email must be a Lark user's own email in the app's contact scope.
7. Each person's own calendar: under Security settings add the redirect URL `<APP_URL>/api/lark/callback` (exactly, including `https://`). The app's login can be shared, so a recruiter presses **Connect Lark** (in the invite form, or on *Interviews coming up*) and signs in to Lark as themselves. That stores their Lark id and name, nothing else, in a signed cookie tied to that device's app session (30 days at most; signing out of the app or *Not you?* ends it). Their invitations then go on their own Lark calendar. Without it, invitations go on the shared organizer as before. Connecting and disconnecting are in the Audit page by name.
8. Free and busy: the invite form tells the recruiter, after they pick a time, whether they are free in Lark then, and offers the next free times inside 09:00 to 18:00 on weekdays in their own time zone. It reads start and end times only, never titles. Needs the app permission to read free/busy (`calendar:calendar.free_busy:read`; `calendar:calendar:readonly` may already cover it). Release and approve a new version after adding it.
9. *Interviews coming up* (`/dashboard/interviews`, linked from the dashboard home) lists scheduled interviews, with the candidate's and the recruiter's answers and a flag when the time was moved or the event was removed in Lark. These are read from Lark when the page opens (the 20 soonest, 10 s limit each). There is no live callback: a decline or a move shows the next time the page is opened.
Check live before relying on it: whether Lark emails external (email-only) attendees, and that `lk_jump_to_browser=true` opens the link in the system browser.
Not yet checked against a live Lark tenant: the sign-in exchange (`/open-apis/authen/v2/oauth/token`, `/open-apis/authen/v1/user_info`), the free/busy list (`/open-apis/calendar/v4/freebusy/list`), and reading an event with its answers (`.../events/:id` and `.../attendees`). They follow Lark's published documentation and are covered by tests against recorded-shape stubs only; try each once with real credentials before relying on it.

### Google Calendar
1. Google Cloud project → create a service account and a JSON key. Put `client_email` in `GOOGLE_SERVICE_ACCOUNT_EMAIL` and `private_key` in `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`.
2. Admin console → Security → API controls → Domain-wide delegation → add the service account's client ID with scope `https://www.googleapis.com/auth/calendar.events`. It can take up to 24 hours.
3. The organizer email must be a user in the Workspace domain.

### Outlook / Microsoft 365
1. Entra admin center → App registrations → New registration (single tenant). Put tenant ID, client ID and a client secret in `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`.
2. API permissions → Microsoft Graph → Application → `Calendars.ReadWrite` → Grant admin consent.
3. Before go-live, limit the app to the recruiters' mailboxes (Exchange RBAC for Applications or an application access policy); otherwise it can reach every mailbox.
4. National clouds only: `MS_GRAPH_BASE`, `MS_LOGIN_BASE`.

## 2. Human-led interviews with transcript import

Settings → tick the platforms allowed. Then, when inviting, choose *A person interviews on a meeting platform*, the platform and (optionally) the meeting link.

1. The candidate's private link opens a consent page instead of an interview: platform, time, what is imported (text only), that an AI drafts notes from their words only, that a person decides, retention, and who receives the text. They agree or decline; declining does not cancel the interview. They can change their mind until the link expires; withdrawing after an import deletes their data.
2. You run the interview on the platform with transcription on. Recording or transcription is the platform's own feature, under your account's settings; tell the candidate at the start.
3. On the candidate's page: *Fetch from <platform>* (when connected) or *Upload transcript file*. Pick which speaker is the candidate; only that speaker's words are assessed. Import, and the usual transcript-only scorecard is drafted.

Import is refused unless the platform is enabled in Settings, the candidate has agreed to the current notice and not withdrawn, and no decision is recorded. Importing again replaces the transcript and scorecard. The preview shows when the meeting started and warns when that is more than three hours from the planned time (a reused room or link can hold another candidate's interview). The platform token can usually read any meeting in the organisation, so check the time and speaker names before importing.

For Lark, the join link and the transcript source differ: put the Lark join link in *Join link* and, after the meeting, the Minutes link in *Transcript source*.

### Lark Meetings (Minutes)
Same custom app as above, plus permissions `minutes:minutes.transcript:export` and, to accept meeting IDs, `vc:record:readonly`; release and approve a new version. Needs a Lark **Pro or Enterprise** plan, and the meeting must be **cloud-recorded** (Lark makes Minutes from recordings); export must be allowed in the Minutes' permissions. Paste the Minutes link (or the meeting ID). Check live: where speaker names appear in Lark's SRT export.

### Microsoft Teams
Same app registration, plus application permissions `OnlineMeetings.Read.All` and `OnlineMeetingTranscript.Read.All` with admin consent. In Teams PowerShell: `New-CsApplicationAccessPolicy -Identity Interviewer -AppIds "<client id>"` then `Grant-CsApplicationAccessPolicy -PolicyName Interviewer -Identity "<recruiter user id>"` (up to 30 minutes). Teams admin: keep Graph access to transcripts and speaker attribution on. The meeting must be a calendar (scheduled) meeting with transcription started. Paste the Teams join link.

### Google Meet — legal review first
Google's Meet REST API overview says it "isn't intended for performance tracking or user evaluation within your domain". Assessing candidates is evaluation of people; have counsel review this before enabling Meet. Setup: enable the Google Meet REST API in the service account's project and add delegation scope `https://www.googleapis.com/auth/meetings.space.readonly`. The organizer must own or attend the meeting, transcription must be on, and the Workspace edition must include transcripts. Transcript entries are deleted by Google 30 days after the meeting. Paste the Meet link or code.

### Zoom
Zoom Marketplace → Develop → Build app → **Server-to-Server OAuth**. Put Account ID, Client ID, Client Secret in `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`. Scopes: `cloud_recording:read:meeting_transcript:admin`, `cloud_recording:read:list_recording_files:admin`, `meeting:read:list_past_instances:admin` (picks the right session of a recurring or personal room) and optionally `meeting:read:past_meeting:admin` (meeting start time); activate the app. Account: either AI Companion meeting summary with transcript retention, or cloud recording with the audio transcript option (Business plan or higher). Paste the meeting link or ID; the passcode is dropped before the fetch. For a recurring or personal room, the session nearest the planned interview time is chosen; to be exact, paste the meeting UUID in *Transcript source*. Only the transcript file is downloaded, never media.

## What still needs a live tenant

Every adapter is tested against the documented request and response shapes with the network stubbed; none has run against a real tenant. Before go-live, on each platform you enable: send one invitation to a test address, update and cancel it, and import one real transcript. Engineer notes listing the exact checks: `.mission/meetings/reports/impl-*.md` and `tx-*.md`.
