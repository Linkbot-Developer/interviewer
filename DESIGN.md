---
name: Interviewer, Calm System
description: A quiet, Apple-style system for reading what a person said: neutral canvas, one obvious action per screen, plain words, generous space; the transcript's words stay in a serif.
colors:
  ink: "#1e212e"
  ink-2: "#4d4c48"
  ink-3: "#625e54"
  surface: "#ffffff"
  canvas: "#f3eee3"
  tint: "#e6dfcf"
  tint-hover: "#dfd7c5"
  tint-active: "#d5ccb8"
  rule: "#1e212e1a"
  edge: "#85807a"
  field-disabled: "#efeae0"
  mark: "#fbe98b"
  ok: "#1d7a46"
  ok-bg: "#edf4f0"
  attn: "#9a5b00"
  attn-bg: "#f7f2eb"
  problem: "#c0271b"
  problem-bg: "#faeeed"
  info: "#0a5cb8"
  info-bg: "#ebf2f9"
  danger-fill: "#c0271b"
  accent-default: "#2f67e0"
  accent-default-hover: "#2d61d1"
  accent-default-pressed: "#2b5bc1"
  accent-default-ink: "#2e64d8"
  accent-default-on-dark: "#2f67e0"
  room: "#15182a"
  room-tile: "#1e212e"
  room-quiet: "#2a2e42"
  room-quiet-hover: "#353a52"
  room-quiet-active: "#3f4560"
  room-btn: "#e9ebef"
  room-btn-hover: "#ffffff"
  room-btn-active: "#d9dbe0"
  room-scrim: "#000000aa"
  room-warn: "#fde9b0"
  room-rec: "#ff6359"
  room-ink: "#f2f3f5"
  room-ink-2: "#b9bec8"
  room-edge: "#8a92a1"
typography:
  caption:
    fontFamily: "'Work Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.35
    letterSpacing: "0.01em"
  body:
    fontFamily: "'Work Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0"
  callout:
    fontFamily: "'Work Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 500
    lineHeight: 1.45
  title3:
    fontFamily: "'Work Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  title2:
    fontFamily: "'Work Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  title1:
    fontFamily: "'Work Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  said:
    fontFamily: "'Iowan Old Style', 'Palatino Linotype', Palatino, Charter, 'Bitstream Charter', Georgia, 'Noto Serif', serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  control: "10px"
  card: "16px"
  sheet: "20px"
  pill: "999px"
  segment: "8px"
spacing:
  space-1: "4px"
  space-2: "8px"
  space-3: "12px"
  space-4: "16px"
  space-5: "24px"
  space-6: "32px"
  space-7: "48px"
  space-8: "64px"
components:
  button:
    backgroundColor: "{colors.tint}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "44px"
  button-primary:
    backgroundColor: "{colors.accent-default}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    padding: "0 24px"
    height: "44px"
  button-pill:
    backgroundColor: "{colors.accent-default}"
    textColor: "#ffffff"
    rounded: "{rounded.pill}"
    padding: "0 32px"
    height: "48px"
  button-danger:
    backgroundColor: "{colors.danger-fill}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    height: "44px"
  button-disabled:
    backgroundColor: "{colors.field-disabled}"
    textColor: "{colors.ink-3}"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "44px"
  chip:
    textColor: "{colors.ink-2}"
    typography: "{typography.caption}"
  note-info:
    backgroundColor: "{colors.info-bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "12px 16px"
  note-attention:
    backgroundColor: "{colors.attn-bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "12px 16px"
  note-problem:
    backgroundColor: "{colors.problem-bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "12px 16px"
  sheet:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "24px"
  dialog:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sheet}"
    padding: "24px"
  evidence-quote:
    backgroundColor: "{colors.mark}"
    textColor: "{colors.ink}"
    typography: "{typography.said}"
  room-button:
    backgroundColor: "{colors.room-quiet}"
    textColor: "{colors.room-ink}"
    rounded: "{rounded.control}"
    height: "44px"
---

# Design System: Interviewer, Calm System

## Overview

**Creative North Star: "The Calm Desk"**

Interviewer is a reading tool before it is a workflow tool. A recruiter opens it to read what a person said and decide for themselves; a candidate opens it once, nervous, to say something to software that must not feel like a judge. Wave 5 (the owner's words: "The UI/UX is still confusing. Make it simple, more proportional, etc. Improve the overall UI/UX using the Apple design system.") turns the earlier dense reading desk into a calm one: fewer things per screen, one obvious action, whitespace instead of borders, the Linkbot type (Plus Jakarta Sans headings, Work Sans text), a warm paper ground, and one agency accent used sparingly.

The rules behind it, each from the Apple design principles (apple-design section 16) and kept because it answers a complaint of the owner:
- **Purpose and simplicity (not minimalism).** Every screen has one job and at most one primary action. What is rare or advanced sits one level deeper (a disclosure, a sheet). Nothing is hidden that the user needs to act. *Reason: the owner is confused by screens that show everything at once.*
- **Familiarity.** The same thing looks and behaves the same everywhere: one button, one field, one row, one sheet, one page header with a back link. Navigation is three plain words. *Reason: consistency lets people predict what happens next.*
- **Craft.** One spacing scale, one type scale, one radius per role, one shadow. Nothing is random; every value is on a list. *Reason: "more proportional".*
- **Calm.** Neutral canvas, white surfaces, hairlines only between rows, translucent bars, 200 ms transitions, press feedback. The agency accent is a primary fill, a link, the focus ring and a selected state, and nothing else.

The idea in one rule that survives from the first system, the signature of the recruiter side: **serif means "the transcript's words for what a person said or typed"; sans means "the software says this".** The candidate's quotes, transcript turns, speaker samples and imported transcript text are set in a serif and, when they are evidence, sit on a highlighter wash with a link back to their turn. Everything the interface and the AI say (labels, summaries, rationales, questions) is sans. The serif claims no more than the data has: a transcript can be machine-made from speech, so a turn whose source is not the server's own transcript says so in a caption (see "Provenance"), and the link on a quote says "Found word for word in the transcript", which is all the check proves. **The signature is recruiter-only.** The candidate side shows no serif: the candidate's trust cues are the approved wording and the structure (one thing per step, plain facts first, reasons next to disabled buttons). No use of the serif stands alone: every one has a text cue (speaker label, source line, "AI draft" tag, the legend).

Three moods share one palette. The **recruiter surfaces** are calm and even: 16px text, 44px controls (36px compact only in desktop tables and toolbars), rows divided by a hairline, one white surface per group on the canvas. The **candidate surfaces** are the same system but relaxed: 17px text, 44px controls (the pill call to action is 48px), one thing per screen, plain words, no clock shouting. The **interview room** is the one dark surface (a call, not a document): near-black, round icon controls like any video call, and red kept for ending the call and for a microphone or camera that is off.

**Key Characteristics:**
- One white surface per group, rows divided by a hairline; no borders around cards, no shadow on cards.
- Serif for the transcript's words, sans for everything else. The highlighter wash marks the words the AI quoted as evidence and nothing else.
- Every status is an icon plus a word in the tone's colour (no fill, no pill background), never colour alone, at most three per row.
- Operable boundaries (field edges, segmented track, selected state) reach 3:1; hairlines are decorative only.
- One floating shadow, for things that float (dialogs, menus, the skip link). Sticky bars are translucent material, never a shadow.
- System font stack only; no network fonts, no new runtime dependency; icons are an own drawn 24px set inlined as SVG (stroke 1.5px at 16px and above, 2px below).
- Calm by default: 200 ms ease-out, enter = fade plus 8px rise, press = scale 0.97 for 100 ms; one authored moment (the evidence jump).

## Colors

A restrained palette: neutral canvas and white surfaces, near-black ink, one highlighter, four meaning colours that always travel with an icon and a word. The agency accent is not part of this palette; it is injected per agency (see "Agency accent rule").

### Neutral
- **Ink** (#1E212E, Linkbot navy): body text, headings, the thumb ring of a selected segment. 16.0:1 on surface, 13.8:1 on canvas, 12.1:1 on tint.
- **Ink 2** (#515154): secondary text, labels, AI rationale text. 7.9:1 on surface, 7.3:1 on canvas.
- **Ink 3** (#68686d): tertiary text, captions, placeholders, disabled text. 5.5:1 on surface, 5.1:1 on canvas, 4.7:1 on tint, 4.9:1 on a disabled field. The floor for any text. (The brief proposed #6e6e73, which is 4.3:1 on tint; it was darkened so the quiet button's grey fill still reads.)
- **Surface** (#ffffff): the white group, dialog and field fill. Legacy name `sheet`.
- **Canvas** (#F3EEE3, warm paper): the page behind the surfaces. Legacy name `desk`.
- **Tint** (#ececf0): secondary button fill, segmented track, skeleton bars. **Tint Hover** (#e3e3e8) and **Tint Active** (#d9d9df): the hover and pressed fill of the secondary button and the icon button (ink on them is 13.2:1 and 12.0:1; Ink 3 on Tint Hover is 4.3:1, so a disabled or caption text is never set on a hovered button).
- **Rule** (rgba(0,0,0,.08)): the hairline between rows and under sticky bars. Decorative only; never the only edge of a control.
- **Edge** (#8a8a8f): the boundary of anything you can operate: field borders, the segmented track ring. 3.4:1 on surface, 3.2:1 on canvas.
- **Field Disabled** (#f0f0f3): fill of a disabled control; text stays Ink 3.

### Highlighter
- **Mark** (#fbe98b): the evidence wash. Used only behind the words the AI quoted as evidence, in the evidence quote and the matching words in the transcript turn. Never on a control, a status, a transcript search hit, a text selection or the evidence-jump flash. Ink on Mark is 13.7:1. Never set accent text on it.
- The wash alone is far under 3:1 against the surface, so it is never the only cue (WCAG 1.4.1). Each assessment carries one legend line: "Serif text is what the candidate said or typed, as the transcript has it. Yellow marks words the AI quoted as evidence." In forced-colors mode the wash becomes a 2px underline.
- A transcript search hit is an ink underline on a tint. The evidence jump outlines the target turn in Ink for 1.4s and fades (tint, outline); under reduced motion the outline stays.

### Meaning (each pairs an icon and a word; text in the tone, a faint 8% tint behind a note)
- **OK** (#1d7a46; 5.4:1 on surface, 4.9:1 on canvas, 4.8:1 on its tint #edf4f0): done, agreed, working, recorded.
- **Attention** (#9a5b00; 5.4 / 5.0 / 4.9 on #f7f2eb): needs a look: draft, demo mode, missing setup, lost connection.
- **Problem** (#c0271b; 5.9 / 5.4 / 5.2 on #faeeed): failed, unverified quote, could not save.
- **Info** (#0a5cb8; 6.5 / 6.0 / 5.8 on #ebf2f9): neutral facts with a time or state: in progress, adjustment applied.
- **Danger Fill** (#c0271b, white text 5.9:1; hover #a82015, press #8f1b11): the single destructive confirm. Never a resting button.

### Agency accent (injected)
- **Accent default** (#2F67E0, Linkbot blue): the fallback when an agency has not set one; white on it is 5.1:1. Its hover is #2d61d1; `deriveAccent` gives the pressed fill, the link ink for light grounds and the on-dark value, so every use passes AA. The raw agency value is never used directly: see "Agency accent rule" for the derived tokens (`--accent-fill` with `--on-accent`, `--accent-ink`, `--accent-on-dark`). The accent appears on the primary button, links, the focus ring and a selected state. Not on headings, decorative icons, borders of cards or backgrounds.

### Interview room
- **Room** (#0f1217), **Room Tile** (#1a1e26), **Room Quiet** (#262b35; hover #323846, pressed #3a4150), **Room Button** (#e9ebef, the light primary button of the room; 14:1 with ink text; hover #ffffff, pressed #d9dbe0, 12.2:1 with ink), **Room Scrim** (#000000aa), **Room Warn** (#fde9b0), **Room Rec** (#ff6359, the recording dot only: 6.0:1 on room, 4.6:1 on room quiet, always beside the word "Recording"), **Room Ink** (#f2f3f5, 16.9:1), **Room Ink 2** (#b9bec8, 10.1:1), **Room Edge** (#8a92a1, 6.0:1 on room, 5.3:1 on tile). Put `bg-room` (or `data-room`) on the room's root: Button and IconButton restyle themselves and the focus ring turns white (18.8:1).

### Named Rules
**The Highlighter Rule.** Mark is the only yellow on the page and it only means "the AI quoted these words as evidence". Search, selection and the jump use other treatments. If a second thing needs emphasis, use weight, not yellow.

**The Two Voices Rule.** Serif is reserved for the transcript's words for what a person said or typed, on recruiter surfaces. Never set a label, summary, button or the interviewer's question in the serif; never set a candidate's words in the sans on a recruiter surface; and never use the serif without a text cue next to it.

**The Icon Plus Word Rule.** No status is communicated by colour alone. Every chip, note and meter state has an icon and a word; shape (tick, triangle, clock) differs from state to state.

**The Sparing Accent Rule.** The agency accent is for the primary action, links, the focus ring and a selected state. If a screen shows it more than three times, remove one.

## Typography

**Font:** Work Sans for the interface and body (`--font-sans`), Plus Jakarta Sans for headings (`--font-heading`, used by the title sizes), Instrument Serif held back for editorial moments (`--font-editorial`, not used on a screen yet). All three load through `next/font/google` in `src/app/layout.tsx` (self-hosted at build, no runtime request). **Evidence font:** the platform's transitional serif, unchanged: `"Iowan Old Style", "Palatino Linotype", Palatino, Charter, "Bitstream Charter", Georgia, "Noto Serif", serif` (`--font-said`). The type scale is unchanged.

### Hierarchy (six classes, no other font sizes; sizes in rem so the user's text-size setting scales the layout)
- **`text-caption`** (400-500, 13px/1.35, +0.01em, Ink 2 or 3): help, meta lines, timestamps, provenance. Never for anything needed to act.
- **`text-body`** (400, 16px/1.5, 0): default text. Measure 65 to 75ch for prose.
- **`text-callout`** (500, 17px/1.45): a row title, a question, the lead line.
- **`text-title3`** (600, 20px/1.3, -0.01em): a section heading.
- **`text-title2`** (600, 28px/1.2, -0.02em): the page title; PageHeader sets it. One per page.
- **`text-title1`** (700, 36px/1.1, -0.03em): one per screen, only login-like heroes, the closing screen and the lobby.
- **Said** (serif 400, 16px/1.6): evidence quotes, transcript lines from the candidate, speaker samples and typed answers on recruiter surfaces. Elements carry `lang` from the interview language. For Japanese, Chinese and Korean (`:lang(ja)`, `:lang(zh)`, `:lang(ko)`) `Said` uses the sans stack, because the generic serif fallback is thin at 16px; the wash, the speaker label and the legend carry the cue there.
- **Candidate density:** body becomes 17px/1.5 inside `Sheet density="candidate"`; inputs are 16px or larger so iOS does not zoom.

*Reason (apple-design 15): tracking is size-specific (negative as size grows, zero at body, slightly positive at the caption), and leading falls as size rises. A fixed value is wrong somewhere.*

### Named Rules
**The Three Tier Rule.** Each screen uses at most three text tiers: ink, ink 2, ink 3. Weight (400/500/600) separates roles inside a tier. 700 only in Title 1.

**The Tabular Rule.** Anything that is counted, timed or compared uses tabular numerals (`font-variant-numeric: tabular-nums`): counts, clock, timestamps, scores, weights.

**The Sentence Case Rule.** No uppercase tracked labels. Table and column headings are sentence case.

**The Balance Rule.** Headings use `text-wrap: balance`, body uses `text-wrap: pretty`.

## Layout

**Recruiter pages fill the window** (Wave 6, owner: "make the screen full width"). The dashboard shell, its header, its setup notes and its pages have no maximum width and are never centred: they share one fluid gutter (`.ui-gutter`: 1.5rem, 2rem from 640px, 3rem from 1024px), so every edge lines up at every window size. A line of text is not the width of the window, though, so only running text and forms keep a measure, always aligned left. The extra width is used for more columns and denser rows, never for thinner stretched rows. *Reason (apple-design 16, flexibility and craft): the layout adapts to the window instead of floating in it, and nothing is stretched past what the eye can follow.*

| Width | Value | Where |
|---|---|---|
| Shell, header, setup notes, lists, tables, pipeline, queue, compare | none (the window, inside the gutter) | all recruiter pages (`PageShell width="fill"`, the default) |
| Running text (`.ui-measure-prose`) | 46rem, left | job description, help paragraphs |
| Form (`.ui-measure-form`) | 40rem, left | settings, new job, add person |
| Card grid (`.ui-tiles`) | columns of 20rem or more, as many as fit | job cards, summaries |
| Two columns (`.ui-split`) | from 64rem: 3fr and 2fr | dashboard: queue and jobs |
| Main and aside (`.ui-main-aside`, `.ui-sticky`) | from 80rem: main and a 20 to 24rem aside, the aside sticky under the 3.25rem app bar | review: transcript and rating and decision |
| Main and media aside (add `.ui-main-aside-media`) | from 80rem: 6 parts main and 5 parts aside (at least 24rem), the aside sticky | review of a recorded interview: transcript and rating, then the recording beside them |
| Candidate side (outside `.ui-app`) | centred 40rem column (`PageShell width="narrow"`) | login, lobby, closing, interview pages |

Every page starts with `PageHeader` (title, optional "Back to X", at most one primary action at the right), with 2rem between regions.

Spacing is one scale in rem: `--space-1..8` = 4, 8, 12, 16, 24, 32, 48, 64px (Tailwind steps 1 2 3 4 6 8 12 16). Within a group use 1 to 3; between groups 5 to 6; between page regions 6 to 8. More space above a heading than below it. *Reason (apple-design 16, craft): every spacing value is a deliberate choice from one list.*

**Controls:** 44px (`--control-h`) everywhere on touch, for the candidate and on phones; 36px compact only for recruiter desktop tables and toolbars (`size="sm"`, 44px on a coarse pointer). The minimum hit area is 44px.

**Interview room:** one column on every width, at most 72rem wide: the header (one row, then a part and progress row), the interviewer tile filling the free height with the candidate's self-view in its bottom-right corner, the status pill and captions, then the control bar. There is no answer box: the room is voice only.

Breakpoints: 480 (button wrap), 640 (dialog becomes a bottom sheet; room controls grow to 56px), 760 (list-to-stack), 768 (candidate sheet), 1000 (review rail). Fixed bars always reserve their height as padding.

### Named Rules
**The One Surface Rule.** A group is one white surface; rows inside are divided by a hairline, not boxed. Never a card inside a card.

**The Reachable Primary Rule.** The primary action of a screen is visible without scrolling at 390x844 or reachable by a persistent action bar or jump link. The review page's decision is second in reading order and in tab order.

## Elevation & Depth

Flat, by tone. The white surface is lighter than the canvas; no card has a shadow or a border. One floating shadow (`0 8px 30px rgba(0,0,0,.12)`) is for things that float: the dialog, a menu, the skip link. Sticky app bar and sticky action bars are a **translucent material** (`rgba(255,255,255,.72)` with `backdrop-filter: blur(20px) saturate(180%)`) with a hairline at the edge; with `@supports not (backdrop-filter)` and `prefers-reduced-transparency: reduce` they become solid white, and with `prefers-contrast: more` they get a real border. A translucent bar never sits on another translucent layer (apple-design 12). The room is separated by tone and 1px lines, never blur.

### Named Rules
**The Tone Not Shadow Rule.** If something needs to look different from its neighbour, change tone or add a hairline. A shadow is a bug unless the thing floats.

## Shapes

One radius per role: **control** 10px (buttons, fields, notes, segments), **card** 16px (sheets), **sheet** 20px (dialogs, bottom sheets), **pill** 999px (the candidate call to action). The one exception: the **segment** thumb inside the segmented track is 8px, so it nests concentrically in the 10px track with a 2px gap. Concentric: a 10px control inside a 16px card with 12px or more padding stays optically nested. Borders: 1px Edge for field boundaries, 1px Rule for dividers; a selected segment is a white thumb with a 2px Ink inset ring and a visible word, not colour. Selected cards use a 2px accent-ink ring plus a "Selected" word.

Focus: 2px accent-ink outline with a 2px offset, appears instantly, white in the room (3:1 on canvas, surface and room). Windows forced-colors mode keeps the system focus and a `Highlight` thumb.

## Components

Every interactive component has default, hover, focus, active, disabled, loading and error where it applies. Motion tokens: press `scale(0.97)` for 100 ms on buttons, rows and segments; colour, opacity and transform over 200 ms ease-out; sheets, dialogs and disclosures enter as opacity plus `translateY(8px)` to 0; focus never animates.

### Buttons
- **Shape:** 10px, 44px tall, 16px/500 label, 0 20px padding. Icon plus label, never icon-only without an accessible name (`IconButton` requires `label`).
- **Primary:** accent fill (`--accent-fill`) with `--on-accent` text; no border. One per screen. Hover and pressed use the derived `--accent-hover` and `--accent-pressed`. On the candidate side add `ui-btn-pill` (48px, pill, automatic inside `Sheet density="candidate"`).
- **Default (secondary):** Tint fill, no border, Ink text. The text names the control; the fill groups it.
- **Quiet:** transparent, Ink 2 text, hover tint; for tertiary actions.
- **Danger:** Danger Fill with white text, only as the final confirm of a destructive action. Red appears nowhere else on a button, except the room's call controls (see "Interview room controls").
- **Disabled:** Field Disabled fill, Ink 3 text, `aria-disabled` (not `disabled`) so it stays in the tab order, plus a visible reason line tied by `aria-describedby`.
- **Loading:** label changes to a progressive verb ("Saving…"), `aria-disabled`, the focus stays on the button.
- **In the room** (`bg-room`/`data-room`): quiet = Room Quiet, primary = Room Button (light), focus ring white.

### Fields
- 10px, white fill, 1px Edge border (3:1+), 16px text, 44px. Label above (callout weight 500), help in caption below, error below with an icon and the word. Invalid: Problem border plus message. Required fields say "(required)" in the label. Focus: the focus ring. Disabled: Field Disabled fill.
- **Segmented** (1 to 5 score, two-up radio cards): a Tint track with a 1px Edge ring; the selected segment is a white thumb with a 2px Ink inset ring and the numeral (cards: accent-ink ring plus a word). The selected state is visible without colour, 14.3:1 against the track.

### Chips and status
- Text with a 14px icon, in the tone's colour (no fill, no border): OK, Attention, Problem, Info, or neutral Ink 2. At most three chips per row. Statuses (single source for `status.tsx`): Invited (link icon, neutral), In progress (clock, info), Completed (check, ok), Connection lost (alert, attention), Withdrawn (x, neutral), Draft (file, attention), Published (neutral), Scorecard ready (check, ok), Scorecard failed (alert, problem), Transcript not imported (file, attention), Decision: No decision yet (info icon, neutral), Shortlisted (check, ok), On hold (pause, attention), Rejected (x, neutral; not red: a rejection is a human decision, not a failure), Disabled (pause, attention). Stage statuses: Advanced (check, ok; the stored decision `proceed` shows "Advanced" with an arrow, same ok family as Shortlisted but another shape and word), Missed (clock, attention), Cancelled (x, neutral), Scheduled (clock, info), Link sent (link, neutral).
- "Awaiting review" is a count in text, not a chip.

### Notes
- Three tiers: **info**, **attention**, **problem**: an 8% tint, the tier icon, caption-size text, 10px radius, 12px 16px padding, no side stripe. At most one per screen. The problem tier is announced at once (`role="alert"`).
- **Setup needed** is one quiet line in the app bar, "Setup needed (n)", linking to Settings, in the colour of the most serious note; the full list (`SetupList`) is the first thing on the Settings page. No banner on every page.
- **Demo or fallback in context** (demo scoring, model unavailable for N turns) appear where they apply, as a note in the group they affect, never above the whole page.
- The mandatory report header ("Decision support for a human reviewer, not a hiring decision.") is a quiet info note at the top of the report: always present.

### Sheet and section
- Sheet: white, 16px radius, no border, no shadow, 24px padding (16px phone, not full bleed). Sections inside: a `text-title3` heading and a hairline above. A disclosure (details) has a 56px summary row with a chevron and the enter animation.
- **DialogSheet:** a native `<dialog>` (focus trap, Esc, backdrop click, focus restored to the opener), 20px radius, floating shadow, a bottom sheet under 640px. One thing at a time: the Users page's "Add person" and the job page's Invite live in one.
- **ActionBar:** the translucent sticky bar at the foot of a long page; a status line at the left, the primary action at the right; one per screen. In the recruiter app it runs under the gutters to both window edges, its content keeps to the page columns, and at the end of the page it sits on the window's bottom edge (`<main>` drops its bottom padding when it holds one).

### Page header
- `PageHeader`: optional back link ("Back to Settings", chevron, 44px), the title in Title 2, an optional subtitle in body Ink 2, and at most one primary action at the right (under the title on phones).

### Empty state
- Left-aligned, a Title 3 line, one or two sentences in Ink 2 and the single next action. No illustration, no centred card.

### List and table rows
- `ListRow`: one-line primary (body, 500), a secondary caption line, meta at the right, and a trailing chevron when the whole row navigates. 56px minimum; hover tint; press scale 0.99 (wide rows; 0.97 would shift too much). Row actions are visible buttons named for the person (`aria-label="Review Priya Raman"`): at most one primary plus one quiet. A secondary or destructive action lives one level deeper, in the row's disclosure (the Users page). Rows stack under 640 to 1000px depending on the table, by container query.

### Assessment (`AssessmentPanel`, D6, D14 M1)
- **One panel per interview.** The review page reads in order: the transcript first, then one "Assessment" sheet under it in the main column. A recording, when there is one, has the side column; without one the side column holds the stages, signals, notes and details. In the sheet the AI's assessment comes first, closed, then each competency once. Both widths work because the panel lays itself out by container query (`@lg` in the overview, `@xl` in a row), not by viewport.
- **Overall view.** An "AI draft" tag and a provenance caption with the date it was prepared; the fit as a Title 3 line ("Strong fit", "Good fit", "Possible fit", "Weak fit", "Not enough evidence", from `BAND_LABELS`), its hint, the weighted score, and the share of the rubric weight behind it when that share is under 100%; the AI's summary in prose; Strengths and Concerns as two short lists, side by side when the panel is wide. It closes with one caption: the fit comes from the competency scores and the guide's weights, and you make the decision. Ink only, never green or red.
- **Competency row** (`ScoreRow`). Name and weight (caption); then two columns when the panel is wide: on the left the AI's score ("AI draft", filled and empty squares, "4 of 5", or "Not enough evidence to score" in words), its rationale in sans, and the evidence quotes; on the right the reviewer's own segmented 1 to 5 control ("Your score"). The row gets `ai` only when the loader's view allows it.
- **When the AI part shows** (`aiAccess` in `src/lib/review/visibility.ts`, the one rule for the review page, compare and exports). Assisted: from the start. Rate first: once this reviewer has scored every competency, because the AI's figure beside an empty control would anchor the human score. Until then the overall view is a closed state ("The AI's assessment opens when you have scored every competency", with squares for how many are scored) and the rows show quotes and controls only. A person who may still give the blind second rating sees neither, in either mode.
- **Closed by default.** Nothing the AI wrote is loaded until the reviewer opens it (`?ai=1`). Closed, it is an "AI draft" tag, one line on what it holds, its state ("Not generated yet", "Being prepared now", "Prepared <date>") and one **Show AI assessment** button. The first click asks the model to write it (one call, stored and reused by every reviewer); later clicks open the stored one. Opened, it has **Regenerate** and **Hide AI assessment**. The quotes and their transcript highlights come and go with it.
- **States.** Being prepared: a clock icon and one line (`role=status`); the button waits for that run instead of starting another. Failed: a Problem note with the reason in words and **Try again**; the last good assessment stays below it. Demo scoring: an Attention note inside the panel. A blind second rater gets "Assessment, second rating", no AI view, no quotes and no Regenerate.
- **Commit.** The score commits after 600 ms idle or when focus leaves the group (arrow keys through 1 to 5 do not save four times), with one announcement ("Saved hh:mm", `role=status`). A visible **Clear score** button unsets it, and a cleared score counts as not scored.
- **Compare** works without any AI figure: each cell is the reviewer's own score (or a blank "Not scored yet") plus the count of quotes found word for word; decision chip; no ranking, no totals.

### Evidence quote and transcript (signature)
- **Quote:** serif 16/1.6, the quoted words on Mark with `box-decoration-break: clone`, a source line in caption ("Found word for word in the transcript", round, time) linking to `#turn-N`; the link's accessible name includes the round and time. Unverified: no wash, dashed Problem underline, an alert icon and "Not found word for word in the transcript; treat as unverified".
- **Transcript:** candidate turns in the serif, interviewer turns sans Ink 2, timestamps caption with tabular numerals, round headings sticky, `lang` on each turn. Jumping from a quote outlines the target turn (see "Highlighter"). Search hits are underlined on a tint.
- **Provenance (M3).** A caption after the speaker name only for non-default sources ("· typed", "· transcribed on their device"), plus one line in the transcript bar when any turn is device-transcribed. AI-written text carries a caption with a file icon: "AI-prepared, demo heuristic, 14:20". Rule: every piece of text that is not the interface's own says where it came from, in words, never by colour or type alone.

### Confirm
- Destructive confirms are inline: the trigger is replaced by the question (callout), a **consequence slot** (body, Ink 2; announced when armed: for deleting a candidate it lists what stays, "The decision and audit entries stay"), a Danger button and Cancel; focus moves to the question; Cancel returns focus to the trigger. Red is only on the final button.

### Step indicator
- Text first: "Step 1 of 2: Before you start" plus a short bar (decorative); an area-local component of the candidate side (`StepLine`).

### Inline save and toasts
- No toasts. Saves announce inline next to the control ("Saved 14:32", OK, `role=status`). Failures appear under the control with an icon and a retry.

### Navigation
- A sticky translucent bar: the agency name or logo at the left, three plain words (Dashboard, Audit, Settings) with the current one marked by `aria-current="page"` and heavier weight, Sign out at the far right (its accessible name includes the signed-in account), nothing else. On phones the same bar wraps the three words onto a second row; no hamburger. A menu appears only when there is a second item, and then as a disclosure, not `role=menu`. Back links are text links with a chevron at least 44px tall: "Back to Settings", "Back to Dashboard".

### Candidate agency mark
- The agency name is set as a wordmark in sans 600. A logo, when present, is an image element with explicit `width` and `height`, max 120x28, no letter tile. On the dark room it sits on a Sheet plate with 6px padding; on light surfaces it has no plate.

### Interview room controls
- A centred bar of round faces, 48px and 56px from 640px, each with a caption label under it: Mute, Camera off, Sound off, a divider, then End. The icons are the room's own line glyphs in `room-parts.tsx`, not `Icon`.
- Each toggle keeps one name and gives its state with `aria-pressed`. Its icon changes: mic to mic-off, camera to camera-off, speaker to speaker-off. A muted microphone or an off camera turns the face Danger Fill, because the interviewer can no longer hear or see the candidate. Sound off turns it Room Button, because it changes only what the candidate hears.
- **End** is a wider Danger Fill pill with a hang-up icon. It never ends the call by itself. It opens a floating confirm above the bar: the question, the consequence, "Keep going" (focused first), "End interview now", and "Stop and delete my data" under a rule. Escape and "Keep going" close it and return focus to End.
- A status pill above the captions says whose turn it is: "Anna is speaking" with three moving bars, "Your turn. Anna is listening." with a live microphone level, and "Anna is thinking…" with three pulsing dots. Muted and blocked use a Room Warn tint.
- The captions follow the phase. They show the interviewer's words while she speaks, the candidate's own words while they answer, and nothing while she thinks. With the sound off, the current question stays on screen under "Anna asked".
- The speaking ring and the current progress segment use `--accent-on-dark`. The recording dot is Room Rec. The avatar tile keeps its ref and size contract (D7).

## Do's and Don'ts

### Do:
- **Do** give every screen one job and at most one primary action; put the rest one level deeper (a disclosure, a sheet). *(apple-design 16, simplicity.)*
- **Do** start each page with `PageHeader` and wrap it in `PageShell`, so the user always knows where they are and how to go back. *(wayfinding.)*
- **Do** take every space, size, radius and font size from the lists above. *(craft.)*
- **Do** set the transcript's words in the serif on recruiter surfaces and every product word in the sans; keep the highlighter for AI-quoted evidence only; give every serif use a text cue.
- **Do** pair every colour state with an icon and a word.
- **Do** use Edge (3:1) for anything operable and Rule only for dividers.
- **Do** give disabled primaries a visible reason line and use `aria-disabled`.
- **Do** announce saves, decisions and errors in a live region and keep focus where the user is.
- **Do** use tabular numerals for counts, clocks and timestamps.
- **Do** run the contrast test (`tests/uiux/system.test.ts`) before changing a token pair, and add the pair to it.
- **Do** respect `prefers-reduced-motion` (opacity only, no transform animation), `prefers-reduced-transparency` and `prefers-contrast: more`.

### Don't:
- **Don't** use the raw agency accent as text, a ring, a progress line or a border; use `--accent-ink` and `--accent-on-dark`. **Don't** put accent text on the highlighter wash. **Don't** override text selection, reuse the wash for search or flash, or show a Rate first reviewer the AI's figure before they have scored every competency.
- **Don't** put more than one primary button on a screen, or more than three chips on a row, or a banner on every page.
- **Don't** use uppercase tracked labels, side stripes, gradient text, a drop shadow on a card, blur on anything but a sticky bar, or a letter-in-a-square logo.
- **Don't** put a card inside a card or wrap every section in a box.
- **Don't** introduce a font download, an icon package or any runtime dependency (no animation library: the motion is CSS).
- **Don't** colour a decision (shortlist green, reject red) as if the software had judged; decisions use the chip set above.
- **Don't** put red anywhere except the final destructive confirm, Problem text, and the room's End, off microphone, off camera and recording dot.

## Voice and tone

- **Candidate (CEFR B1):** one idea per sentence, 20 words or fewer, present tense, name the actor ("Anna asks the questions. A person decides."), no idioms or phrasal verbs where a plain verb exists, numbers as digits, dates written out ("Thursday, 17 December 2026 at 10:30"). Say what the button does ("Join interview", "Stop and delete my data"). Reassure with facts, not adjectives. Notice and consent wording is frozen (D7); this section governs new microcopy only.
- **Recruiter:** terse and specific. Verb plus object on buttons ("Create link", "Save note", "Add person"), counts as numbers, no exclamation marks, no "Oops". Errors say what happened and what to do next. No environment-variable names outside Settings. Navigation names its content: "Dashboard", "Audit", "Settings".
- **Never:** "Seamless", "unlock", "supercharge", em dashes as empty values (write "Not set"), emoji.

## Motion

Purposeful and short, CSS only. Press: `scale(0.97)` for 100 ms (rows 0.99). Colour, opacity and transform: 200 ms ease-out `cubic-bezier(.22,1,.36,1)`. Sheets, dialogs and disclosures: opacity plus `translateY(8px)` to 0. Focus ring: instant. The evidence jump: 1.4s once, an outline and tint that fade. No page-load choreography; properties named explicitly, never `transition: all`. Under `prefers-reduced-motion: reduce`: no transform animation and no press scale, the enter animation becomes an opacity fade, colour and opacity feedback stays. *(apple-design 14: reduced motion is a gentler equivalent, not no feedback.)* Springs and gesture physics (apple-design 3 to 9) are not used: there are no drags in this product, and a motion library would be a new runtime dependency.

## Agency accent rule (D7, D14 B1)

The agency accent is configured by the agency and can be light, dark, saturated or grey. The old rule ("a primary button's text is ink or white, whichever contrasts more") fails for ordinary brand colours whose luminance is between 0.183 and 0.220: neither ink nor white reaches 4.5:1 on them (#0284c7 4.25, #8b5cf6 4.23, #6366f1 4.47, #808080 4.41). The helper therefore **derives tokens**. It lives at `src/components/ui/accent.ts` (uiux-owned, not under `src/lib`); the fixtures are `src/components/ui/__fixtures__/accent-derived.json`.

1. `--accent-fill` and `--on-accent`. If the better of Ink and white reaches 4.5:1 on the accent, the fill is the accent unchanged. Otherwise the accent is moved toward white or toward ink, in 1% steps, whichever needs fewer steps, until its better on-colour reaches 4.5:1. `--on-accent` is that better on-colour. `--accent-hover` and `--accent-pressed` are the fill stepped for hover and press. Settings says "Your colour was adjusted slightly so button text stays readable" only when the fill changed.
2. `--accent-ink`: the accent mixed toward Ink in 1% steps until 4.5:1 on both surface and canvas. Link text, the focus ring, a selected ring, and any line or mark that must be seen on a light surface (this also clears 3:1 for non-text).
3. `--accent-on-dark`: the accent mixed toward white until 3:1 on Room and Room Tile. The current progress segment, the speaking ring and the Send border in the room.

The accent constants in `accent.ts` (surface #fcfcfb, canvas #e9ecef) stay conservative against the lighter Wave 5 surfaces, so every derived pair holds with margin. Results for the fixtures (10 of 10 pass):

| Accent | Fill (adjusted?) | On-colour on fill | Ink (text on surface) | On-dark (room) | Raw accent as text on surface (old) |
|---|---|---|---|---|---|
| #2F67E0 (default) | #2d61d1 hover | white 5.08 | see deriveAccent | #2f67e0 | see deriveAccent |
| #2f5bea | same | white 5.52 | #2f5bea 5.38 | #2f5bea 3.40 | 5.38 |
| #f5d90a (yellow) | same | ink 12.28 | #766c17 5.21 | #f5d90a 13.23 | **1.38** |
| #1a1a1a (near-black) | same | white 17.40 | #1a1a1a 16.95 | #6a6a6a 3.47 | 16.95 (on the room **1.08**) |
| #0d9488 (teal) | same | ink 4.65 | #0f776f 5.26 | #0d9488 5.01 | **3.65** |
| #e11d48 (rose) | same | white 4.70 | #cf1d44 5.23 | #e11d48 3.99 | 4.58 |
| #0284c7 (sky) | **#0c89c9** | ink 4.51 (was 4.25) | #0670a7 5.27 | #0284c7 4.58 | **3.99** |
| #8b5cf6 (violet) | **#8659ed** | white 4.50 (was 4.23) | #7851d4 5.21 | #8b5cf6 4.43 | **4.12** |
| #6366f1 (indigo) | **#6265ef** | white 4.54 (was 4.47) | #595cd6 5.21 | #6366f1 4.20 | **4.35** |
| #808080 (grey) | **#838383** | ink 4.59 (was 4.41) | #6a6b6c 5.20 | #808080 4.75 | **3.85** |

A light accent still reads as a button: dark text on the fill (12.3:1 for yellow). A near-black accent is a black button with white text and a lighter progress line in the room. No accent is refused.

**Logo.** Light surfaces: no plate. Dark room: a Sheet plate with 6px padding. Always `width`/`height` attributes, max 120x28, `object-fit: contain`; the agency name stays beside it as text so identity does not rely on the image. No logo: wordmark only.

## Slots for the sysdesign interface deltas (D14 M6)

Layout accommodates these; nothing here is designed around missing data. Slots marked "hidden" stay out of the build until the delta arrives (D10).
1. **Receipt in the turn body (delta 1).** Not a design element. It needs a scoped exception to the room freeze (E2): `room.tsx` adds two fields to the existing turn request body, in the shape given by `reports/p2-provenance.md`; nothing else in the fetch changes.
2. **Provenance (delta 2).** See "Provenance" under Components: per-turn caption for non-default sources, one line in the transcript bar, and AI text captions.
3. **Account (delta 3).** Sign out at the far right of the app bar, its accessible name carrying the signed-in account; 44px on touch. A menu only when a second item exists.
4. **Users page (delta 4).** Route `/dashboard/settings/users`, entered from Settings, shown to administrators only (everyone else gets a short "Administrators only" page). People are `ListRow`-style rows (name and email, role, a Disabled chip when disabled) in one surface; "Add person" is the page's one primary action and opens a `DialogSheet` (name, email, role, temporary password); Reset password, Change role and Disable or Enable sit in each row's disclosure, with `ConfirmAction` and a consequence slot, and two inline guards (you cannot disable or demote yourself; the last administrator cannot be removed).
5. **Audit (delta 5).** One exported label map from action code to sentence, with a safe fallback that never prints a raw code; a "Deleted candidate" chip with no link for pseudonymised rows; candidate requests shown as a source, not a person; actor emails wrap on the stacked phone row.
6. **Processors list (delta 6).** The candidate notice and the meeting consent page must read the same entries. Version-bump order: the `NOTICE_VERSION` and `MEETING_NOTICE_VERSION` bumps land in the same build as the approved wording, so no candidate consents to a new version with old text.
7. **Deletion text lists what is kept (delta 7).** The ConfirmAction consequence slot carries it ("Delete the transcript, scores, flags and personal details. The decision and audit entries stay. This cannot be undone.").
8. **Stage control (R6), per-person account extras, structured notice (R8):** hidden.
9. **Score or band optional (D6):** see "Assessment"; the job's review mode decides when the AI part shows.

## Contrast

Token pairs are pinned in `tests/uiux/system.test.ts` and listed with ratios in `.mission/uiux/reports/w5-f1.md` (the accent fixtures stay pinned by `tests/uiux/accent.test.ts`). Highlights: ink on surface 16.8, ink 2 7.9, ink 3 5.5 (text floor; 5.1 on canvas, 4.7 on tint), edge on surface 3.4 and canvas 3.2 (controls), ok/attention/problem/info text on surface 5.4 to 6.5 and on their tints 4.8 to 5.8, white on danger 5.9, ink on mark 13.7, room ink 16.9, room ink 2 10.1, room edge 6.0 on the room, white focus ring on the room 18.8, white on the default accent 7.6.
