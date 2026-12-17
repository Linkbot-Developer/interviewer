import type { Db } from "@/lib/db";
import type { jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { initialState, type InterviewState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";

type JobInput = Parameters<typeof templateGuide>[0];

/** The insert row for a published en-US job with the template guide for `input`. */
export const publishedJob = (id: string, input: JobInput, at: Date, extra: Partial<typeof jobs.$inferInsert> = {}): typeof jobs.$inferInsert => ({
  id,
  ...input,
  language: "en-US",
  status: "published",
  guide: templateGuide(input),
  createdAt: at,
  updatedAt: at,
  ...extra,
});

/** Invites "Sam Lee" to `jobId` and starts the interview at `now`, returning the started candidate. */
export async function startInterview(db: Db, { jobId = "job1", state = initialState(), now = new Date(Date.now() - 60_000) }: { jobId?: string; state?: InterviewState; now?: Date } = {}) {
  const { token } = await createInvite(db, { jobId, name: "Sam Lee", email: `sam${Math.random()}@example.com`, ttlDays: 7 });
  const started = await consumeInvite(db, token, { state, now });
  if (!started.ok) throw new Error("could not start");
  return started.candidate;
}
