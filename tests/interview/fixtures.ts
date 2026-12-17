import { templateGuide } from "@/lib/guide/mock";
import type { Guide } from "@/lib/guide/schema";
import { initialState, type InterviewState } from "@/lib/interview/state";

export const MIN = 60_000;
export const job = { title: "Senior Frontend Engineer", description: "We build a design system in React and TypeScript. The team is fully remote across Europe.", seniority: "Senior", lengthMinutes: 45 };
export const BEHAVIORAL = 1;
export const LONG = "I worked with the team on the migration, we agreed an approach together, split the work between us and reviewed each other's changes before every release over several weeks";

export const freshGuide = (): Guide => structuredClone(templateGuide(job));

/** A state with the behavioral round's first question asked, overridden by `extra`. */
export const inBehavioralRound = (extra: Partial<InterviewState> = {}): InterviewState => ({ ...initialState(), roundIndex: BEHAVIORAL, askedInRound: 1, seedIndex: 1, ...extra });
