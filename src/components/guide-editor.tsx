"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveGuide } from "@/app/dashboard/actions";
import { saveJobStages } from "@/app/dashboard/stages/actions";
import { RoundStagePick, StageEditor } from "@/components/jobs/stages/stage-editor";
import { stagePresets } from "@/components/jobs/stages/stage-plan";
import type { StageDef, StageMode } from "@/lib/stages/types";
import { issuesByRound, minutesOver, roundSummary } from "@/components/jobs/guide-rules";
import { blankRound, RoundEditor } from "@/components/jobs/round-editor";
import { Button } from "@/components/ui/button";
import { Help } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { SaveStatus } from "@/components/ui/save-status";
import { Disclosure } from "@/components/ui/sheet";
import { ActionBar } from "@/components/ui/action-bar";
import { StatusChip } from "@/components/ui/status-chip";
import type { Guide, Round } from "@/lib/guide/schema";

const MIN_ROUNDS = 3;
const MAX_ROUNDS = 8;

const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Edits a draft guide. Rounds are collapsed rows with a one-line summary. Nothing is saved until the
 * recruiter presses Save draft or Publish guide (the save checks the whole guide, so a half-edited draft
 * is usually not valid); leaving with unsaved changes asks first.
 */
export function GuideEditor({
  jobId,
  initial,
  lengthMinutes,
  stageMode = "combined",
  initialStages = null,
}: {
  jobId: string;
  initial: Guide;
  lengthMinutes: number;
  /** A staged job also edits its stage plan here; one Save covers both. A combined job is exactly as before. */
  stageMode?: StageMode;
  initialStages?: StageDef[] | null;
}) {
  const [guide, setGuide] = useState<Guide>(initial);
  const staged = stageMode !== "combined";
  const [stages, setStages] = useState<StageDef[]>(() => initialStages ?? (staged ? stagePresets(initial)[0]?.stages ?? [] : []));
  // A combined job snapshots the guide alone, as it always did; a staged one snapshots the guide and its stages.
  const snap = (g: Guide, s: StageDef[]) => (staged ? JSON.stringify([g, s]) : JSON.stringify(g));
  const [savedJson, setSavedJson] = useState(() => snap(initial, stages));
  const [issues, setIssues] = useState<string[]>([]);
  const [save, setSave] = useState<{ state: "idle" | "saving" | "saved" | "error"; at?: string; text?: string }>({ state: "idle" });
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState("");
  const [pending, startTransition] = useTransition();
  const [action, setAction] = useState<"save" | "publish" | null>(null);
  const router = useRouter();

  const total = guide.rounds.reduce((n, r) => n + (Number(r.minutes) || 0), 0);
  const over = minutesOver(total, lengthMinutes);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- snap only reads `staged`, which never changes for a mounted editor
  const dirty = useMemo(() => snap(guide, stages) !== savedJson, [guide, stages, savedJson]);
  const { byRound, general } = issuesByRound(issues);

  // Where a click on a link was headed while there were unsaved changes; null when nobody is leaving.
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => {
    if (leaving) document.getElementById("leave-stay")?.focus();
  }, [leaving]);
  const leave = () => {
    const to = leaving!;
    setLeaving(null);
    if (to.startsWith("/")) router.push(to);
    else window.location.assign(to);
  };

  // Leaving the page with unsaved work asks first (the browser's own prompt; its wording is not ours).
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    // beforeunload does not fire for in-app navigation (the Dashboard link, the back link), so ask on a plain click on a link that leaves this page.
    const guard = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin === window.location.origin && to.pathname === window.location.pathname) return; // an anchor on this page, such as "#round-2"
      // Not a native dialog (it blocks automation and reads inconsistently): an in-page question with Stay / Leave.
      e.preventDefault();
      e.stopPropagation();
      setLeaving(to.origin === window.location.origin ? to.pathname + to.search + to.hash : to.href);
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", guard, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", guard, true);
    };
  }, [dirty]);

  // After an add, remove or move, focus goes where the person was working and a polite message says what happened.
  const nextFocus = useRef<string | null>(null);
  const say = (message: string, focusId?: string) => {
    nextFocus.current = focusId ?? null;
    setSaid(message);
  };
  useEffect(() => {
    if (!nextFocus.current) return;
    document.getElementById(nextFocus.current)?.focus();
    nextFocus.current = null;
  });

  // Focus goes to the list of problems once, when a save or publish reports them.
  const issuesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (issues.length > 0) issuesRef.current?.focus();
  }, [issues]);

  const setOpen = (id: string, open: boolean) =>
    setOpened((s) => {
      // One round open at a time: opening one closes the others.
      if (open) return new Set([id]);
      const next = new Set(s);
      next.delete(id);
      return next;
    });
  const setRound = (i: number, next: Round) => setGuide((g) => ({ ...g, rounds: g.rounds.map((r, k) => (k === i ? next : r)) }));

  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= guide.rounds.length) return;
    setGuide((g) => {
      const rounds = [...g.rounds];
      [rounds[i], rounds[j]] = [rounds[j]!, rounds[i]!];
      return { ...g, rounds };
    });
    say(`Round ${i + 1} moved ${by < 0 ? "up" : "down"}. It is now round ${j + 1} of ${guide.rounds.length}.`, `r${j}-${by < 0 ? "up" : "down"}`);
  };

  const addRound = () => {
    // New rounds go before the wrap-up, which has to stay last.
    const fresh = blankRound();
    const at = Math.max(0, guide.rounds.length - 1);
    setGuide((g) => ({ ...g, rounds: [...g.rounds.slice(0, -1), fresh, ...g.rounds.slice(-1)] }));
    setOpen(fresh.id, true);
    say(`Round ${at + 1} added. ${guide.rounds.length + 1} rounds.`, `r${at}-title`);
  };

  const removeRound = (i: number) => {
    setGuide((g) => ({ ...g, rounds: g.rounds.filter((_, k) => k !== i) }));
    say(`Round ${i + 1} removed. ${guide.rounds.length - 1} rounds left.`, "add-round");
  };

  const submit = (publish: boolean) =>
    startTransition(async () => {
      if (pending) return;
      setAction(publish ? "publish" : "save");
      setSave({ state: "saving" });
      const sent = guide;
      try {
        if (staged) {
          // The stage plan is saved first (the server checks it against the guide); a refusal is shown with the guide's own problems.
          const plan = await saveJobStages(jobId, stageMode, stages);
          if (!plan.ok) {
            setIssues([plan.error ?? "The stages could not be saved."]);
            setSave({ state: "error", text: "Not saved. Fix the problems listed above." });
            return;
          }
        }
        const result = await saveGuide(jobId, sent, publish);
        setIssues(result.issues);
        if (result.ok) setSavedJson(snap(sent, stages));
        if (result.ok && publish) return router.replace(`/dashboard/jobs/${jobId}?published=1`);
        setSave(result.ok ? { state: "saved", at: clock() } : { state: "error", text: "Not saved. Fix the problems listed above." });
      } catch {
        setSave({ state: "error", text: "Could not save. Check your connection and try again." });
      }
    });

  const showSave = dirty && save.state === "saved" ? "idle" : save.state;

  return (
    <div>
      <p className="text-body flex flex-wrap items-center gap-x-3 gap-y-1">
        <Icon name="clock" size={20} />
        <span className="num font-medium">
          {total} of {lengthMinutes} min planned
        </span>
        {over !== null && <StatusChip status="over_time" label={`Over by ${over} min`} />}
      </p>

      {issues.length > 0 && (
        <div ref={issuesRef} tabIndex={-1} className="mt-4 outline-offset-4">
          <Note tier="attention" role="alert" title="Fix these before publishing:">
            <ul className="list-disc pl-5">
              {[...byRound.entries()].flatMap(([n, list]) =>
                list.map((x) => {
                  const round = guide.rounds[n - 1];
                  return (
                    <li key={x}>
                      {round ? (
                        <a href={`#round-${n}`} className="underline underline-offset-4" onClick={() => setOpen(round.id, true)}>
                          {x}
                        </a>
                      ) : (
                        x
                      )}
                    </li>
                  );
                }),
              )}
              {general.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </Note>
        </div>
      )}

      {staged && (
        <section aria-labelledby="stages-h" className="mt-6 mb-6">
          <h3 id="stages-h" className="text-title3 mb-3">
            Stages
          </h3>
          <StageEditor guide={guide} mode={stageMode} stages={stages} onChange={setStages} />
        </section>
      )}

      <ol className="ui-divide mt-4">
        {guide.rounds.map((round, i) => {
          const n = i + 1;
          const roundIssues = byRound.get(n) ?? [];
          const summary = `${roundSummary(round)}${roundIssues.length > 0 ? " · Needs attention" : ""}`;
          return (
            <li key={round.id} id={`round-${n}`} className={staged ? "lg:flex lg:items-start lg:gap-4" : undefined}>
              {staged && (
                <div className="order-2 pt-2 lg:w-60 lg:shrink-0">
                  <RoundStagePick guide={guide} stages={stages} roundId={round.id} index={i} onChange={setStages} />
                </div>
              )}
              <div className={staged ? "order-1 min-w-0 flex-1" : undefined}>
              <Disclosure
                open={opened.has(round.id)}
                onToggle={(o) => setOpen(round.id, o)}
                summary={
                  <span className="flex items-baseline gap-3">
                    <span className="num text-ink-3">{n}</span>
                    <span className="min-w-0 break-words">{round.title || "Untitled round"}</span>
                  </span>
                }
                meta={<span className="hidden sm:inline">{summary}</span>}
              >
                <p className="text-caption mb-4 text-ink-2 sm:hidden">{summary}</p>
                <RoundEditor round={round} index={i} issues={roundIssues} update={(next) => setRound(i, next)} say={say} />
                {/* Order and removal live inside the open round, so a collapsed row is only its number, title and summary. */}
                <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-rule pt-4">
                  <Button id={`r${i}-up`} type="button" size="sm" variant="quiet" aria-label={`Move round ${n} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    Move up
                  </Button>
                  <Button id={`r${i}-down`} type="button" size="sm" variant="quiet" aria-label={`Move round ${n} down`} disabled={i === guide.rounds.length - 1} onClick={() => move(i, 1)}>
                    Move down
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    aria-label={`Remove round ${n}`}
                    disabled={guide.rounds.length <= MIN_ROUNDS}
                    describedBy={guide.rounds.length <= MIN_ROUNDS ? `round-${n}-floor` : undefined}
                    onClick={() => removeRound(i)}
                  >
                    Remove round
                  </Button>
                  {guide.rounds.length <= MIN_ROUNDS && <Help id={`round-${n}-floor`}>A guide needs at least {MIN_ROUNDS} rounds.</Help>}
                </div>
              </Disclosure>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="mt-4">
        <Button id="add-round" type="button" variant="quiet" icon="next" disabled={guide.rounds.length >= MAX_ROUNDS} describedBy={guide.rounds.length >= MAX_ROUNDS ? "add-round-why" : undefined} onClick={addRound}>
          Add round
        </Button>
        {guide.rounds.length >= MAX_ROUNDS && <Help id="add-round-why">A guide can have at most {MAX_ROUNDS} rounds.</Help>}
      </div>

      {/* Polite announcements for add, remove and move. */}
      <p role="status" className="sr-only">
        {said}
      </p>

      {leaving && (
        <div role="alert" className="mt-6">
          <Note tier="attention" title="Leave without saving?">
            Your changes to this guide have not been saved and will be lost.
            <span className="mt-3 flex flex-wrap gap-2">
              <Button id="leave-stay" type="button" variant="primary" size="sm" onClick={() => { setLeaving(null); document.getElementById("save-draft")?.focus(); }}>
                Stay
              </Button>
              <Button type="button" size="sm" onClick={leave}>
                Leave
              </Button>
            </span>
          </Note>
        </div>
      )}

      <ActionBar
        label="Save or publish the guide"
        action={
          <>
            <Button id="save-draft" type="button" loading={pending && action === "save"} disabled={pending && action !== "save"} onClick={() => submit(false)}>
              {pending && action === "save" ? "Saving…" : "Save draft"}
            </Button>
            <Button type="button" variant="primary" loading={pending && action === "publish"} disabled={pending && action !== "publish"} onClick={() => submit(true)}>
              {pending && action === "publish" ? "Publishing…" : "Publish guide"}
            </Button>
          </>
        }
      >
        <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
          <span role="status" className="inline-flex items-center gap-1.5 font-medium text-attn">
            {dirty && (
              <>
                <Icon name="alert" size={14} />
                Unsaved changes
              </>
            )}
          </span>
          <SaveStatus state={showSave} at={save.at} errorText={save.text} onRetry={save.state === "error" ? () => submit(action === "publish") : undefined} />
        </span>
      </ActionBar>
    </div>
  );
}
