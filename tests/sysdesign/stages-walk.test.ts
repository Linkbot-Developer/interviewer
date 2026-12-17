import { describe, expect, it } from "vitest";
import { checkInvariants, checkStep, derivedStatus, type SessionSnap, type Snapshot } from "@/lib/stages/invariants";
import { transition, type StageCtx } from "@/lib/stages/machine";
import { STAGE_EVENTS, type StageDecision, type StageEvent, type StageKind, type StageMode, type StageState } from "@/lib/stages/types";

// b1 step 3: 10,000 seeded random walks over the FULL event set, with two actors whose actions interleave, against an
// in-memory model of the application. The model applies `transition` to the state it holds at the moment of the write
// (a conditional write), so a stale read becomes a refusal. Invariants are asserted after every step.

/** mulberry32: a small seeded PRNG so every failure replays from its seed. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Row = { stageIndex: number; state: StageState; decision: StageDecision | null; cancelled: boolean; openAt: number | null; closeAt: number | null; holdsPii: boolean; cal: number; kind: StageKind; consent: boolean; interrupted: boolean; purge: number | null };
type World = { mode: StageMode; stageCount: number; rows: Row[]; closed: boolean; deleted: boolean; purge: number | null; now: number };

const DAY = 100;
const newRow = (stageIndex: number, state: StageState, kind: StageKind, window: [number, number] | null): Row => ({ stageIndex, state, decision: null, cancelled: false, openAt: window?.[0] ?? null, closeAt: window?.[1] ?? null, holdsPii: true, cal: 1, kind, consent: kind === "meeting", interrupted: false, purge: null });

function build(rand: () => number): World {
  const mode: StageMode = (["combined", "scheduled", "gated"] as const)[Math.floor(rand() * 3)]!;
  const stageCount = mode === "combined" ? 1 : 1 + Math.floor(rand() * 4);
  const kind = (): StageKind => (rand() < 0.3 ? "meeting" : "ai");
  const rows: Row[] = [];
  if (mode === "scheduled") for (let i = 0; i < stageCount; i++) rows.push(newRow(i, i === 0 ? "open" : "planned", kind(), [i * 200, i * 200 + 150]));
  else rows.push(newRow(0, "open", kind(), null));
  const w: World = { mode, stageCount, rows, closed: false, deleted: false, purge: null, now: 0 };
  recompute(w);
  return w;
}

const live = (w: World, i: number) => w.rows.find((r) => r.stageIndex === i && !r.cancelled);
const startedLike: StageState[] = ["started", "completed", "advanced", "held", "rejected", "shortlisted"];
const statusOf = (w: World) => derivedStatus(w.rows, w.closed);

function recompute(w: World) {
  if (w.deleted) {
    w.purge = null;
    for (const r of w.rows) r.purge = null;
    return;
  }
  w.purge = w.now + 30 * DAY;
  for (const r of w.rows) r.purge = w.purge;
}

function ctxOf(w: World, r: Row, acts: { confirmed: boolean; acknowledged: boolean }): StageCtx {
  const pred = live(w, r.stageIndex - 1);
  const next = live(w, r.stageIndex + 1);
  return {
    mode: w.mode,
    isFinal: r.stageIndex === w.stageCount - 1,
    singleStage: w.stageCount === 1,
    kind: r.kind,
    predecessorProceeded: r.stageIndex === 0 || pred?.state === "advanced",
    nextStageStarted: next ? startedLike.includes(next.state) : false,
    interrupted: r.interrupted,
    acknowledged: acts.acknowledged,
    confirmed: acts.confirmed,
    applicationRejected: statusOf(w) === "rejected",
    applicationClosed: w.closed || w.deleted,
    windowOpenNow: r.openAt === null || (r.openAt <= w.now && w.now < (r.closeAt ?? Infinity)),
    hasConsent: r.consent,
    otherSessionStarted: w.rows.some((o) => o !== r && !o.cancelled && o.state === "started"),
  };
}

const DECISION: Partial<Record<StageEvent, StageDecision>> = { recruiter_advance: "proceed", recruiter_hold: "hold", recruiter_reject: "reject", recruiter_shortlist: "shortlist" };

function apply(w: World, r: Row, event: StageEvent, acts: { confirmed: boolean; acknowledged: boolean }): boolean {
  // The clock events only fire when the clock says so; they never carry a decision.
  if (event === "window_opens" && (r.openAt === null || w.now < r.openAt || w.now >= (r.closeAt ?? Infinity))) return false;
  if (event === "window_closes" && (r.closeAt === null || w.now < r.closeAt)) return false;
  const t = transition(r.state, event, ctxOf(w, r, acts));
  if ("refused" in t) return false;
  const idx = r.stageIndex;
  r.state = t.next;
  for (const fx of t.effects) {
    switch (fx) {
      case "set_decision":
        r.decision = DECISION[event] ?? null;
        break;
      case "clear_decision":
        r.decision = null;
        break;
      case "create_next_stage": {
        if (idx + 1 < w.stageCount && !live(w, idx + 1)) {
          const old = [...w.rows].reverse().find((o) => o.stageIndex === idx + 1);
          const window: [number, number] | null = old?.openAt != null && old.closeAt != null ? [old.openAt, old.closeAt] : null;
          const nr = newRow(idx + 1, w.mode === "gated" ? "open" : "planned", old?.kind ?? "ai", window);
          nr.purge = w.purge;
          w.rows.push(nr);
        }
        break;
      }
      case "cancel_next_stage": {
        const n = live(w, idx + 1);
        if (n && (n.state === "planned" || n.state === "open" || n.state === "missed")) cancel(n);
        break;
      }
      case "cancel_later_stages":
        for (const o of w.rows) if (!o.cancelled && o.stageIndex > idx && (o.state === "planned" || o.state === "open" || o.state === "started")) cancel(o);
        break;
      case "cancel_other_sessions":
        for (const o of w.rows) if (o !== r && !o.cancelled && (o.state === "planned" || o.state === "open" || o.state === "started")) cancel(o);
        break;
      case "cancel_calendar":
        if (event === "recruiter_cancel") r.cal = 0;
        else for (const o of w.rows) if (o.cancelled || statusOf(w) === "rejected" || w.closed || event === "recruiter_hold") o.cal = event === "recruiter_hold" ? (o.cancelled ? 0 : o.cal) : 0;
        break;
      case "erase_stage_data":
        r.holdsPii = false;
        break;
      case "erase_application":
        w.deleted = true;
        for (const o of w.rows) {
          o.holdsPii = false;
          o.cal = 0;
        }
        break;
      case "close_application":
        w.closed = true;
        break;
      default:
        break;
    }
  }
  if (event === "recruiter_reschedule" && r.openAt !== null) {
    // A new window starting now, wide enough to be open.
    r.openAt = w.now;
    r.closeAt = w.now + 150;
  }
  if (event === "candidate_finishes") r.interrupted = false;
  if (t.effects.includes("clear_session_hash") || event === "recruiter_reopen") r.interrupted = false;
  recompute(w);
  return true;
}

function cancel(o: Row) {
  o.state = "cancelled";
  o.cancelled = true;
  o.cal = 0;
}

function snapshot(w: World): Snapshot {
  const app = { mode: w.mode, stageCount: w.stageCount, status: statusOf(w), closed: w.closed, deleted: w.deleted, purgeAfter: w.purge };
  const sessions: SessionSnap[] = w.rows.map((r) => ({
    stageIndex: r.stageIndex,
    state: r.state,
    decision: r.decision,
    cancelled: r.cancelled,
    // The link predicate as the real system computes it: open, inside the window, predecessor proceeded, application active.
    linkUsable:
      !w.deleted && !r.cancelled && r.state === "open" && statusOf(w) === "active" && !w.closed && (r.openAt === null || r.openAt <= w.now) && (r.closeAt === null || w.now < r.closeAt) &&
      (r.stageIndex === 0 || live(w, r.stageIndex - 1)?.state === "advanced"),
    openAt: r.openAt,
    closeAt: r.closeAt,
    holdsPii: r.holdsPii,
    activeCalendarEvents: r.cal,
    purgeAfter: r.purge,
  }));
  return { app, sessions, now: w.now };
}

function walk(seed: number, steps: number): { applied: number; refused: number } {
  const rand = prng(seed);
  const w = build(rand);
  const trail: string[] = [];
  let applied = 0;
  let refused = 0;
  // Two actors. Each reads (picks a target and event) in one step and writes in a later one, so the other actor can change the world in between.
  type Pending = { rowRef: Row; event: StageEvent; confirmed: boolean; acknowledged: boolean } | null;
  const pending: Pending[] = [null, null];
  const check = (where: string, before?: Snapshot, event?: StageEvent) => {
    const after = snapshot(w);
    const problems = [...checkInvariants(after), ...(before && event ? checkStep(before, after, event) : [])];
    if (problems.length) throw new Error(`seed ${seed} ${where}: ${problems.join("; ")}\nmode=${w.mode} stages=${w.stageCount}\ntrail:\n${trail.join("\n")}`);
  };
  check("initial");
  for (let step = 0; step < steps; step++) {
    if (rand() < 0.5) w.now += Math.floor(rand() * 120);
    const actor = rand() < 0.5 ? 0 : 1;
    const p = pending[actor];
    if (!p) {
      const rowRef = w.rows[Math.floor(rand() * w.rows.length)]!;
      let event = STAGE_EVENTS[Math.floor(rand() * STAGE_EVENTS.length)]!;
      if (event === "candidate_withdraws" && rand() < 0.9) event = "candidate_finishes";
      pending[actor] = { rowRef, event, confirmed: rand() < 0.7, acknowledged: rand() < 0.5 };
      continue;
    }
    pending[actor] = null;
    const before = snapshot(w);
    // Some candidate events are only reachable after the real world moved the row there: mark interruptions at random.
    if (p.event === "candidate_finishes" && rand() < 0.4) p.rowRef.interrupted = true;
    const did = apply(w, p.rowRef, p.event, p);
    trail.push(`${step} actor${actor} ${p.event} stage${p.rowRef.stageIndex}${p.rowRef.cancelled ? "(cancelled row)" : ""} ${did ? "-> " + p.rowRef.state : "refused"}`);
    if (did) applied++;
    else refused++;
    check(`step ${step}`, before, p.event);
  }
  return { applied, refused };
}

describe("random walks over the full event set (model, two interleaving actors)", () => {
  it("10,000 seeded walks keep every invariant after every step", () => {
    let applied = 0;
    let refused = 0;
    for (let seed = 1; seed <= 10_000; seed++) {
      const r = walk(seed, 60);
      applied += r.applied;
      refused += r.refused;
    }
    // The walks must actually exercise the machine, not only be refused.
    expect(applied).toBeGreaterThan(20_000);
    expect(refused).toBeGreaterThan(20_000);
  }, 120_000);

  it("a planted bug is caught: a model that lets Advance skip the predecessor check violates invariant 4", () => {
    const w: World = { mode: "scheduled", stageCount: 2, rows: [newRow(0, "completed", "ai", [0, 100]), newRow(1, "open", "ai", [0, 100])], closed: false, deleted: false, purge: null, now: 10 };
    recompute(w);
    expect(checkInvariants(snapshot(w)).join(" ")).toMatch(/4:/);
  });
});
