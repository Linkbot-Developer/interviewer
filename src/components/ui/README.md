# Shared UI primitives (Wave 5: the calm, Apple-style system)

Tokens: `src/app/globals.css`, rules and reasons: `DESIGN.md`. Wave 3's props below are the contract and did not change; what changed is how everything looks, plus the new pieces in the next section.
**The prop types are frozen.** A change goes through t78, not into the file.

## Wave 5: what you build screens from

**Spacing** (`--space-1..8` = 4 8 12 16 24 32 48 64 px, in rem; in Tailwind the same steps are `1 2 3 4 6 8 12 16`, so `p-5`, `gap-5`, `mt-10` and the like are off the scale): use nothing else. **Type**: six classes, no other font sizes. 

| Class | Size / leading | Weight | Tracking | Use |
|---|---|---|---|---|
| `text-caption` | 13px / 1.35 | 400-500 | +0.01em | help, meta, timestamps |
| `text-body` | 16px / 1.5 | 400 | 0 | everything you read (17px on a candidate sheet comes from `Sheet density="candidate"`) |
| `text-callout` | 17px / 1.45 | 500 | 0 | a row title, a question |
| `text-title3` | 20px / 1.3 | 600 | -0.01em | a section heading |
| `text-title2` | 28px / 1.2 | 600 | -0.02em | the page title (PageHeader does it) |
| `text-title1` | 36px / 1.1 | 700 | -0.03em | one per screen, only login, closing and lobby heroes |

**Radii**: `rounded-control` 10px (buttons, fields), `rounded-card` 16px (sheets, cards), `rounded-sheet` 20px (dialogs), `rounded-full` (pills). **Heights**: controls are 44px (`--control-h`); `size="sm"` is 36px, for recruiter desktop tables and toolbars only (it is 44px on a touch screen). **Widths**: `PageShell`, full width on recruiter pages; see "Width helpers". **Colour**: `bg-desk` (the canvas), `bg-sheet` (white surfaces), `text-ink` / `text-ink-2` / `text-ink-3`, `border-edge` for anything you operate; status text `text-ok` `text-attn` `text-problem` (always with an icon and a word). The agency accent only on the primary button, links (`text-accent-ink`), the focus ring and a selected state.

New files (import each from its own file):

| File | Export | Notes |
|---|---|---|
| `page-shell.tsx` | `PageShell({ width?: "fill" \| "narrow" \| "reading" \| "wide", as?: "div" \| "main" })` | The page container, 2rem between children. **Recruiter pages fill the window** (`fill`, the default; no maximum width, no centring; the dashboard layout supplies the gutter). `reading` and `wide` are kept and behave like `fill` there; `narrow` there is a 40rem column aligned left. On the candidate side `narrow` is still the centred 40rem column. See "Width helpers" below. |
| `page-header.tsx` | `PageHeader({ title, back?: { href, label }, subtitle?, action? })` | The wayfinding header: `<h1>` in title2, `back` renders "Back to {label}" with a chevron, at most ONE primary `action` at the right (under the title on a phone). Put it first in a PageShell. |
| `action-bar.tsx` | `ActionBar({ action, children?, label? })` | The sticky translucent bar at the foot of a long page (review decision, guide Save, Invite): `children` = a status line on the left, `action` = the buttons on the right. One per screen. |
| `dialog-sheet.tsx` | `DialogSheet({ open, onClose, title, description?, footer?, children })` (client) | A modal sheet on a native `<dialog>`: focus trap, Esc and a backdrop click call `onClose` (you set `open` false), focus returns to what had it, bottom sheet under 640px. Title is the dialog's name. Use it for "Invite" etc. |
| `icon-button.tsx` | `IconButton({ icon, label, variant?: "default" \| "quiet" \| "danger", loading?, disabled? })` (client) | 44px round icon button; `label` is required (accessible name and tooltip). |
| `skeleton.tsx` | `PageSkeleton`, `SkeletonBar` | Static grey rows, no spinner. |
| `stage-track.tsx` | `StageTrack({ stages: { title, state: "done" \| "current" \| "upcoming" \| "closed" }[], label })`, `stageTrack(stages)`, `TrackStage`, `TrackState` | Multi-stage interviews (spec s1, section 3). Server-safe. See "StageTrack" below. |

**StageTrack** (frozen props: `stages`, `label`). An `<ol aria-label="Stages">` with one 20px shaped step per stage and your `label` ("Stage 2 of 3 · Deep dive") in a caption beside it. The four states are four shapes, never colour alone: **done** = tick in a ring (ok colour), **current** = dot in a ring (accent ink, `aria-current="step"`), **upcoming** = empty ring (ink 3), **closed** = cross in a ring (ink 3, "will not happen"). Each `<li>` carries `sr-only` text "Stage 2, Deep dive, current" (others: "done", "not started", "will not happen"). Strokes only, so forced-colors keeps it; renders nothing for an empty list. Use it in a `ListRow` (the pipeline) or under a page header (the candidate page); do not show a one-step track (combined jobs).
`stageTrack(stages: { n, title, state: StageState }[])` returns `{ stages, label }` from the server's stage states so screens do not each re-derive it: a stage is **done** once a later stage has been reached or its decision is final (advanced, shortlisted, rejected); the last stage reached is **current** (open, started, completed and waiting, held, missed); after an advance or before anything starts the next planned stage is current and later ones **upcoming**; **cancelled** and everything after a **rejection** is **closed**; a missed stage makes the label end "· Missed". It only draws what the server said; it never decides anything.
**StatusChip** gained five stage keys: `advanced` (check, ok), `missed` (clock, attention), `cancelled` (x, neutral), `scheduled` (clock, info), `link_sent` (link, neutral).

**Width helpers (wave 6: the recruiter shell is full width)** (all in `globals.css`; plain classes, no props). The dashboard layout sets `.ui-app` and one fluid `.ui-gutter` (1.5rem, 2rem from 640px, 3rem from 1024px) on the header, the setup notes and `<main>`, so all three share the same edges; nothing caps the window. Fill the width well (more columns, denser rows), never stretch thin rows; keep a readable measure only for text and forms:

| Class | Does | Use it for |
|---|---|---|
| `ui-fill` | `width: 100%; min-width: 0` | a block (table wrapper, list) that must take the whole column |
| `ui-measure-prose` | `max-width: 46rem`, left-aligned | a description, help paragraph, any running text |
| `ui-measure-form` | `max-width: 40rem`, left-aligned | a form (settings, new job); not centred, never floating |
| `ui-tiles` | grid of as many columns of 20rem+ as fit | job cards, summary tiles (note: `ui-cards` is Segmented's) |
| `ui-split` | one column; from 64rem two (3fr \| 2fr) | dashboard: queue \| jobs |
| `ui-main-aside` | one column; from 80rem main (1fr) \| aside (20 to 24rem, `--split-aside`) | review: transcript \| rating and decision |
| `ui-main-aside-media` | with `ui-main-aside`: from 80rem main (6fr) \| aside (5fr, at least 24rem) | review of a recorded interview: transcript and rating \| recording |
| `ui-sticky` | from 80rem `position: sticky` under the app bar (`--bar-h`), scrolls inside if taller | the aside of `ui-main-aside` |

Do not put a width, `max-w-*` or `mx-auto` on a recruiter page shell. A table wider than its column scrolls inside its own wrapper, never the page.

**Candidate pill**: the single primary call to action on a candidate screen is `<Button variant="primary" className="ui-btn-pill">` (automatic inside `<Sheet density="candidate">`).
**The dark room**: put `className="bg-room"` (or `data-room`) on the room's root; `Button` and `IconButton` inside it restyle themselves (quiet grey, the primary is a light button, the focus ring is white). No prop.
**Shell helpers** (`src/components/shell`): `SetupList` (the full "Setup needed" list for the top of Settings: `<SetupList {...setupInput(cfg?.privacyContact)} />`, `setupInput` is in `setup-input.ts`, server only), `SetupNotes` (the one-line "Setup needed (n)" in the app bar), `MainNav`, `FocusNotice`.
**Chips** are text with an icon (no fill): at most three per row. **Notes**: at most one per screen.

Wave 3 reference (props unchanged; looks changed):

Import each from its own file: `import { Button } from "@/components/ui/button"`. There is no barrel.

| File | Exports | Client? |
|---|---|---|
| `accent.ts` | `deriveAccent`, `accentStyle`, `contrast`, `DEFAULT_ACCENT`, `AccentTokens` | no |
| `icon.tsx` | `Icon`, `IconName` | no |
| `button.tsx` | `Button`, `LinkButton`, `ButtonVariant`, `ButtonOwnProps` | yes (click guard) |
| `field.tsx` | `Field`, `Label`, `Help`, `FieldError`, `FieldProps` | no |
| `segmented.tsx` | `Segmented`, `SegmentedOption` | yes |
| `status-chip.tsx` | `StatusChip`, `StatusKey` | no |
| `note.tsx` | `Note` | no |
| `sheet.tsx` | `Sheet`, `Section`, `Disclosure` | no |
| `empty-state.tsx` | `EmptyState` | no |
| `list-row.tsx` | `ListRow`, `StackBelow` | no |
| `save-status.tsx` | `SaveStatus` | no |
| `confirm-action.tsx` | `ConfirmAction` | yes |
| `cx.ts` | `cx(...classes)` (internal helper, free to use) | no |

"No" means there is no `"use client"` directive: the file works in a server component and in a client component.
A function prop (`onToggle`, `onRetry`) only works when the parent is a client component, as always.

## Rules for everyone

- Use the tokens (`bg-sheet`, `bg-desk`, `border-edge`, `border-rule`, `text-ink-2`, `text-ink-3`, `text-ok`, `text-problem`, ...), not the old names (`bg-card`, `border-line`, `text-ink-soft`, `.btn`, `.chip`, `.banner`), which stay only until every screen has moved.
- Field boundaries and the segmented track have a 1px `edge` border (3:1). `rule` is a hairline between rows, never an edge. Three text tiers: `ink`, `ink-2`, `ink-3`; weights 400, 500, 600 (700 only in `text-title1`).
- The agency accent is `bg-accent-fill` plus `text-on-accent` on the one primary button (no border). Text or lines in the accent use `text-accent-ink` (light surfaces) or `text-accent-on-dark` (the room). Never the raw colour, never accent text on the evidence wash.
- Counted, timed or compared numbers: Tailwind `tabular-nums` (or `.num`). Serif is `.said`, only for words a person said or typed, always with a text cue next to it. The evidence wash is `.wash`.
- A status is an icon plus a word. Use `StatusChip`; do not draw a dot or a coloured word.
- Motion: no `animate-*` (pulse, spin, shimmer) unless it has `motion-reduce:animate-none`; the global kill of animations is gone, so nothing else protects it. Loading states are static grey bars.
- Forced colours: a state shown only by a background (a selected segment) needs a `forced-colors` rule or an icon.

## Accent: `accent.ts`

```ts
deriveAccent("#8b5cf6"); // { accent, fill, hover, pressed, on, adjusted, ink, onDark }
accentStyle("#8b5cf6");  // { "--accent-fill", "--accent-hover", "--accent-pressed", "--on-accent", "--accent-ink", "--accent-on-dark" }
```

Put `style={accentStyle(cfg.accentColor)}` on the page wrapper. Invalid input derives from `DEFAULT_ACCENT` (`#0f5c6e`).
`adjusted` is true when `fill` differs from `accent`: Settings says "Your colour was adjusted slightly so button text stays readable".
`hover` and `pressed` (used by `.ui-btn-primary`) are the fill stepped 8% and 16% away from its on-colour, so the 4.5:1 rule holds in every state; a fill already next to that extreme steps the other way as far as 4.5:1 allows. Do not darken a primary button with `filter: brightness()`: it darkens the text too.
Tested against `tools/accent-derived.json` and a 206-colour sweep (`tests/uiux/accent.test.ts`).

## `Icon`

`<Icon name size? title? className? />`. Names: check alert info x chev back next mic cam kbd vol clock link copy file user more shield pause send.
Sizes 14, 16, 20 (default), 24. Stroke 2 below 16, else 1.5. Decorative (`aria-hidden`) unless `title` is given, which makes it `role="img"` with that name. Colour is `currentColor`.

```tsx
<Icon name="check" size={16} />
<Icon name="mic" title="Microphone" />
```

## `Button`, `LinkButton`

| Prop | Type | Notes |
|---|---|---|
| `variant` | `"default" \| "primary" \| "quiet" \| "danger"` | default = tint fill, no border. primary = accent fill; one per screen. quiet = transparent. danger = only the final confirm of a destructive action. |
| `size` | `"md" \| "sm"` | md 44px (pill and 48px inside `<Sheet density="candidate">`), sm 36px for recruiter desktop tables and toolbars (44 on touch) |
| `loading` | `boolean` | Label stays (you change it to a verb: "Saving…"). `aria-disabled`, `aria-busy`. Focus stays on the button. |
| `disabled` | `boolean` | Rendered as `aria-disabled="true"`, stays in the tab order. Click and Enter are ignored and cancel a form submit. Never use the native `disabled`. |
| `describedBy` | `string` | Id of the visible reason line (`<Help id>`). Merged with any `aria-describedby`. |
| `icon` | `IconName` | Leading icon, 16px. |
| rest | button attributes (`LinkButton`: anchor attributes plus `href`) | `type` is not forced: in a form a `Button` submits unless you pass `type="button"`. |

```tsx
<Help id="send-why">Add at least one question first.</Help>
<Button variant="primary" disabled describedBy="send-why">Create link</Button>
<LinkButton href="/dashboard/jobs/new" icon="next">New job</LinkButton>
```

### A visible reason next to a disabled button (audit A-17, A-28)

A disabled primary always says why, in words on the page. Never a tooltip, never colour alone.

```tsx
const why = !hasQuestions ? "Add at least one question first." : null;

<div>
  <Button variant="primary" disabled={Boolean(why)} describedBy={why ? "create-why" : undefined}>Create link</Button>
  {why && <Help id="create-why">{why}</Help>}
</div>
```

- Render the reason line only while the button is disabled, directly under the button (or beside it on a wide row), with `Help` (13px, ink-3). Its `id` goes in `describedBy`, so a screen reader reads it with the button.
- The line says what is missing and what to do: "Add at least one question first.", not "Disabled".
- The button stays in the tab order (it is `aria-disabled`, not `disabled`), so keyboard and screen-reader users reach it and hear the reason.
- Use `loading` for a button that is only busy: no reason line is needed, the label says "Saving…".
- Several reasons: show the first one the person can fix; the rest appear as that one is fixed.

A disabled `LinkButton` renders a link without a destination (`role="link"`, `aria-disabled`).
The brief called the reason prop `reason`; the build spec says `describedBy`, and that is the name used.

## `Field`, `Label`, `Help`, `FieldError`

`Field` props: `id` and `label` (required), `help`, `error`, `required`, `as` (`"input"` default, `"textarea"`, `"select"`) plus every attribute of that element.
It renders the label (with "(required)" when `required`), the control, the help line and the error, and sets `aria-describedby` and `aria-invalid`. Text is 16px; 44px high, 10px radius, 1px Edge border.
Help is `${id}-help`, the error is `${id}-error` and is `role="alert"`.

```tsx
<Field id="email" name="email" type="email" label="Email" required autoComplete="username" error={state.error} />
<Field as="textarea" id="note" name="note" label="Note" help="Only you and other recruiters see this." rows={5} />
<Field as="select" id="role" name="role" label="Role"><option value="recruiter">Recruiter</option></Field>
```

`Label` is `{ htmlFor, optional?, children }` ("(optional)" after the label). `Help` is `{ id?, children }`. `FieldError` is `{ id?, live?, children }`: icon plus words; `live` makes it `role="alert"`.
Keep the `name` of every input that a server action reads: `tests/uiux/form-contract.test.ts` checks them.

## `Segmented`

The 1 to 5 score control and the two-up choice cards. Native radios inside a `role="radiogroup"` fieldset; arrow keys select.

| Prop | Type | Notes |
|---|---|---|
| `name` | `string` | radio name; also submitted with a form |
| `legend` | `ReactNode` | visible, or wrap in `<span className="sr-only">` |
| `options` | `{ value, label, description?, ariaLabel? }[]` | |
| `value` | `string \| null` | start value; a later change from the parent replaces the state and drops a pending commit |
| `onChange` | `(v \| null) => void` | every change |
| `onCommit` | `(v \| null) => void` | once per burst: `commitDelayMs` after the last change, when focus leaves the group, on unmount, or from Clear (null). A repeat of the last committed value is skipped. |
| `commitDelayMs` | `number` | default 600 |
| `clearLabel` | `string` | when set, a quiet button with this label shows while a value exists; it sets null and commits at once |
| `variant` | `"segments" \| "cards"` | segments: selected = ink fill. cards: selected = Edge plus inset ink plus the visible word "Selected". |
| `disabled` | `boolean` | |

```tsx
<Segmented name="score" legend="Your score for Problem solving" variant="segments" value={mine}
  options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n }))}
  onCommit={(v) => save(v)} clearLabel="Clear score" />
```

A pending change is committed on blur, on unmount (navigation) and after `commitDelayMs`; it is lost if the tab is closed inside that window.
The parent's `value` is an echo when it equals what is shown or the last commit; an echo never reverts a newer pick, so it is safe to pass the server's value back after a save.

## `StatusChip`

`<StatusChip status label? />`. `label` replaces the word, for statuses with a number.

| status | icon | tone | word |
|---|---|---|---|
| invited | link | neutral | Invited |
| started | clock | info | In progress |
| completed | check | ok | Completed |
| expired | clock | attention | Expired |
| connection_lost | alert | attention | Connection lost |
| withdrawn | x | neutral | Withdrawn |
| draft | file | attention | Draft |
| published | check | neutral | Published |
| scorecard_ready | check | ok | Scorecard ready |
| scorecard_failed | alert | problem | Scorecard failed |
| transcript_missing | file | attention | Transcript not imported |
| no_decision | info | neutral | No decision yet |
| shortlist | check | ok | Shortlisted |
| hold | pause | attention | On hold |
| reject | x | neutral | Rejected (a human decision, not a failure) |
| over_time | alert | attention | Over time; pass `label="Over by 4 min"` |
| disabled | pause | attention | Disabled |
| deleted_candidate | x | neutral | Deleted candidate |
| adjustment | clock | info | Extra time; pass `label="Extra time 25%"` |

`expired` and `published` are not in DESIGN.md's list; they take the tone and icon above.

## `Note`

`<Note tier title? icon? role?>`: `tier` is `"info" | "attention" | "problem" | "plain"`. Icon plus words, no side stripe. `problem` has `role="alert"` unless you pass another; use `role="status"` for a note that changes while the page is open.

```tsx
<Note tier="attention" title="Demo mode">No AI model key is set. Scores are a simple heuristic.</Note>
```

## `Sheet`, `Section`, `Disclosure`

- `Sheet`: `as` (`section` default, or `aside`), `labelledBy` (names the sheet; give it the id of its heading), `padded` (default true), `density` (`"recruiter"` default, `"candidate"`: 17px text, pill 48px primary inside). Not full bleed on phones any more: a white 16px-radius group on the canvas. A `<form>` goes inside the sheet (a Sheet takes no form attributes).
- `Section`: `title`, `titleId` (labels the section when both are set), `level` (`2` default, `3` for a section inside a section), `action` (right of the title), children. A 1px rule above, 20px padding; the first one has no rule.
- `Disclosure`: native `<details>`, 56px summary with `summary`, `meta` (right-aligned text) and a chevron. `open` plus `onToggle(open)` to control it, `defaultOpen` to leave it to the browser. The chevron does not turn under reduced motion.

## `EmptyState`

`<EmptyState title action?>children</EmptyState>`: left-aligned, no illustration. Children say when it fills; `action` is the one next step.

## `ListRow`

For `<ul className="ui-divide">`. `primary`, `secondary`, `meta` (chips, counts), `actions` (visible buttons named for the person: `aria-label="Review Priya Raman"`), `href`, `ariaLabel`, `stackBelow` (`640 | 760 | 900 | 1000`, default 760).
With `href` and no `actions` the whole row is the link. With both, the primary text is the link and it is stretched over the row (`ui-row-link`), the actions sit above it, so the target is the whole row and the buttons still work.
`ariaLabel` **replaces** the row's text for a screen reader, so the chips in `meta` ("Scorecard ready", "No decision yet") are not read. Leave it off unless the name is complete, or put the status in it: `ariaLabel="Priya Raman, scorecard ready, no decision yet"`.
A row with a negative side margin (`-8px`) clips inside a parent with `overflow: hidden` and no padding: give such a parent padding.
`stackBelow` is a fixed set (not any number) so each value is a static CSS class. It is the width of the list (a container query on `.ui-divide`), not of the screen: a row in a 360px column stacks on a 1440px screen.

## `SaveStatus`

`<SaveStatus state at? onRetry? errorText? />`, `state` is `"idle" | "saving" | "saved" | "error"`. The `role="status"` region is always rendered, so a change is announced. Shows "Saving…", "Saved 14:32" (`at` already formatted), or `errorText` (default "Could not save.") with a Retry button when `onRetry` is set.

## `ConfirmAction`

Replaces `confirm-button.tsx`. Props: `label`, `confirmLabel`, `question?`, `consequence?` (any content, announced with the group), `tone?` (`"danger"` default, or `"default"`), `pending?`, `onConfirm?`.
Armed: the trigger is replaced by a group with the question (focused), the consequence, the confirm button and Cancel. It announces "Confirm: {confirmLabel}, or cancel. Nothing has been changed yet." and "Cancelled." on Cancel only (after a confirm it says nothing: your own result message is the news); Cancel returns focus to the trigger.
No `onConfirm`: the confirm button is `type="submit"` for the surrounding form, and when that form's action has finished (`useFormStatus`) the group closes by itself and `pending` is not needed. With `onConfirm`: `type="button"`, the group closes when the promise resolves and stays open if it rejects. **Catch your own errors** in `onConfirm`: a rejection is re-thrown from the click handler as an unhandled rejection.

```tsx
<form action={deleteCandidate}>
  <ConfirmAction label="Delete candidate" confirmLabel="Delete everything" question="Delete everything this person said?"
    consequence="The decision and audit entries stay. This cannot be undone." />
</form>
```

## Tokens

Colours: `ink ink-2 ink-3 sheet(=surface) desk(=canvas) tint rule edge field-disabled mark ok ok-bg attn attn-bg problem problem-bg info info-bg danger`, accent `accent-fill accent-ink accent-on-dark on-accent`, room `room room-tile room-quiet room-quiet-hover room-quiet-active room-scrim room-warn room-ink room-ink-2 room-edge room-btn`.
Radii `rounded-control` (10), `rounded-card` (16), `rounded-sheet` (20), `rounded-full` (pill), `rounded-meter` (a full pill, for bars). Serif `font-said`. Easing `ease-out` is the exponential curve `cubic-bezier(.22,1,.36,1)`. The old names (`bg-paper`, `bg-card`, `border-line`, `text-ink-soft`, `text-good`, `bg-accent`, `.btn`, `.card`, `.chip`, `.banner`, ...) are removed; `tests/uiux/system.test.ts` fails if one comes back. Use `bg-desk`, `bg-sheet`, `text-ink-2`, `text-ok`, `bg-accent-fill`, `Button`, `StatusChip`, `Note`.
`room` and `room-tile` moved by one unit per channel (see globals.css) so the on-dark contrast maths holds exactly; `room-btn` (#e9ebef) is from `tools/contrast.py`, not the component map's list.
