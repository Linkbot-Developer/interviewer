<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Learned User Preferences

- The candidate interview room is voice and video only. Never add typed answers or a recruiter setting that lets a candidate type.
- The AI takes its turn automatically after the candidate pauses. Do not ask the candidate to confirm they finished answering.
- Code comments only explain what an important function does. Delete comments that give rationale, history, or reasons.
- Keep AI features token efficient and cheap. Generate AI output only when a user asks for it, and store it instead of regenerating it on each page view.
- Never credit Claude in git: no Co-Authored-By trailer, no "Generated with Claude Code" line, no Claude author or committer.
- Calendar invites target Google Calendar and Apple Calendar, not Lark.
- The recruiter candidate list is a table with row actions and a link to the candidate detail page.

## Learned Workspace Facts

- Stack is Next.js 16 App Router, React 19, Tailwind 4, Drizzle with Turso/libSQL, deployed on Vercel. The package manager is pnpm 10.30.1.
- Every AI interview is recorded, and each recording is stored as one MP4 per interview in Cloudflare R2, not Vercel Blob.
- The candidate review page has two columns: the transcript with the Assessment panel below it on the left, and the recording on the right.
- One Assessment panel merges the AI report and the scorecard. The AI assessment starts collapsed, is generated only when a reviewer asks for it, and is stored in the database.
- When running local servers or tests, blank VERCEL_OIDC_TOKEN, TURSO_DATABASE_URL, and the AI keys, and set ALLOW_DEMO_MODE=true and AVATAR_PROVIDER=local, so no paid AI call or production database write happens.
