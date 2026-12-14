# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Primary: recruiters and staff of one recruitment agency. They create jobs, edit interview guides, invite candidates, read transcripts and scorecards, rate candidates and record decisions. They work at a desktop for long sessions and need to scan, compare and act quickly.
Secondary: candidates, who open a private link once, usually on a phone or laptop, and take a voice interview with an AI interviewer (or a meeting with a person). A high-stakes, one-time visit by someone who may be nervous.
Also: a second reviewer who rates a candidate blind from the transcript only, and an administrator who manages staff accounts and settings.

## Product Purpose
AI-led video interviews for a single recruitment agency, plus human-led meeting interviews with transcript import, optionally run as several stages. The AI interviewer asks the guide's questions; a recruiter reads a transcript-only scorecard and decides. Success: recruiters spend less time on first-round screening and every candidate gets the same questions and a fair, explained process.

## Positioning
Decision support for a human reviewer, not a hiring decision. Scoring reads transcript content only, never face, voice or appearance; no audio or video is stored; only a recruiter's click advances or rejects a candidate; reviewers rate before they see AI numbers (Rate first).

## Constraints
- The report header reads "Decision support for a human reviewer, not a hiring decision."
- Candidate notice, consent, closing and withdrawal wording is approved legal text: layout and type may change, meaning may not (versions in src/lib/env.ts and src/lib/meetings/import.ts; approved wording in .mission/uiux/artifacts/legal/approved-wording.md).
- Single agency, not multi-tenant. No billing, no ATS, no mobile app. Configurable agency name and accent colour must keep working.
- Accessibility: WCAG 2.2 AA is the bar; reduced motion, reduced transparency and increased contrast are honoured.

## Voice
Plain, direct, calm. No hiring-tech jargon, no hype. Never implies the AI judges or decides.

## Never feel like
An automated hiring machine, a corporate HR portal, or playful and gimmicky. (Owner, 2026-12-14.)

## Priority (owner, 2026-12-14)
Recruiter screens first, taken all the way to done. Only then the candidate screens.
