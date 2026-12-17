import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

// The server actions run as a signed-in recruiter, outside a request.
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireRecruiter: async () => ({ email: "rec@example.com", role: "recruiter", name: null, sessionId: "s1" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }), headers: async () => new Headers() }));

import { getDb, type Db } from "@/lib/db";
import { applications, auditLog, candidates, jobs, type Job } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { consumeInvite, createInvite, findByToken } from "@/lib/invite";
import { initialState } from "@/lib/interview/state";
import { inviteApplicantCore } from "@/lib/stages/invite-applicant";
import { stagePresets } from "@/lib/stages/presets";
import { createInviteAction } from "@/app/dashboard/actions";
import { deleteJob, setJobArchived, updateJobDetails } from "@/app/dashboard/jobs/actions";
import { updateInvitee, withdrawInvite } from "@/app/dashboard/invites/actions";

const D = 24 * 3_600_000;
let db: Db;
let seq = 0;
const GUIDE = templateGuide({ title: "Finance Lead", description: "Billing and reconciliation for a growing team.", seniority: "Senior", lengthMinutes: 45 });
const DESCRIPTION = "We are hiring a finance lead to own billing, reconciliation and month-end close.";

beforeAll(async () => {
  process.env.DATABASE_URL = `file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-crud-")), "t.db")}`;
  process.env.APP_URL = "https://example.test";
  process.env.SESSION_SECRET = "x".repeat(40);
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
});

async function job(extra: Partial<Job> = {}): Promise<string> {
  const id = `job${++seq}`;
  const now = new Date();
  await db.insert(jobs).values({ id, title: "Finance Lead", description: DESCRIPTION, seniority: "Senior", lengthMinutes: 45, language: "en-US", status: "published", guide: GUIDE, createdAt: now, updatedAt: now, ...extra });
  return id;
}
const jobRow = async (id: string) => (await db.select().from(jobs).where(eq(jobs.id, id)))[0];
const row = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
const auditFor = (jobId: string, action: string) => db.select().from(auditLog).where(and(eq(auditLog.jobId, jobId), eq(auditLog.action, action)));
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};
const email = () => `person${++seq}@example.com`;
const invite = (jobId: string) => createInvite(db, { jobId, name: "Sam Lee", email: email(), ttlDays: 7, retentionDays: 30 });
const tokenOf = (link: string) => link.split("/i/")[1]!;

describe("job details", () => {
  it("a draft changes every detail, and the audit row names the fields, not the values", async () => {
    const id = await job({ status: "draft" });
    const r = await updateJobDetails(null, form({ jobId: id, title: "Head of Finance", description: `${DESCRIPTION} Remote.`, seniority: "Lead", lengthMinutes: 30, language: "de-DE" }));
    expect(r).toEqual({ ok: true, message: "Details saved." });
    expect(await jobRow(id)).toMatchObject({ title: "Head of Finance", description: `${DESCRIPTION} Remote.`, seniority: "Lead", lengthMinutes: 30, language: "de-DE" });
    const [entry] = await auditFor(id, "job_updated");
    expect(entry).toMatchObject({ actor: "rec@example.com", detail: "title, description, seniority, lengthMinutes, language" });
  });

  it("a published job changes its title only: the details the interview reads are locked", async () => {
    const id = await job();
    expect(await updateJobDetails(null, form({ jobId: id, title: "Finance Lead (EMEA)" }))).toMatchObject({ ok: true });
    expect((await jobRow(id))?.title).toBe("Finance Lead (EMEA)");

    for (const change of [{ description: `${DESCRIPTION} Changed.` }, { lengthMinutes: 15 }, { language: "de-DE" }, { seniority: "Junior" }]) {
      const r = await updateJobDetails(null, form({ jobId: id, title: "Finance Lead (EMEA)", ...change }));
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining("Duplicate the job") });
    }
    expect(await jobRow(id)).toMatchObject({ description: DESCRIPTION, lengthMinutes: 45, language: "en-US", seniority: "Senior" });
    expect(await auditFor(id, "job_updated")).toHaveLength(1);
  });

  it("invalid input is refused and nothing is written", async () => {
    const id = await job({ status: "draft" });
    expect(await updateJobDetails(null, form({ jobId: id, title: "x" }))).toMatchObject({ ok: false, error: "Enter a job title" });
    expect(await updateJobDetails(null, form({ jobId: id, lengthMinutes: 20 }))).toMatchObject({ ok: false });
    expect(await updateJobDetails(null, form({ jobId: "nope", title: "Anything" }))).toEqual({ ok: false, error: "Job not found." });
    expect((await jobRow(id))?.title).toBe("Finance Lead");
    expect(await auditFor(id, "job_updated")).toHaveLength(0);
  });
});

describe("archive and restore", () => {
  it("archiving closes the job to new invites on both invite paths, keeps existing links, and restoring reopens it", async () => {
    const id = await job();
    const { token } = await invite(id);
    expect(await setJobArchived(id, true)).toMatchObject({ ok: true });
    expect((await jobRow(id))?.archivedAt).toBeInstanceOf(Date);

    expect(await createInviteAction(id, { name: "New Person", email: email() })).toEqual({ ok: false, error: "This job is archived. Restore it to invite candidates." });
    expect(await inviteApplicantCore(db, id, { name: "New Person", email: email() }, { actor: "rec@example.com", base: "https://example.test" })).toEqual({ ok: false, error: "This job is archived. Restore it to invite candidates." });
    // A link sent before the archive still starts the interview.
    expect((await consumeInvite(db, token, { state: initialState() })).ok).toBe(true);

    expect(await setJobArchived(id, false)).toMatchObject({ ok: true, message: "Job restored." });
    expect((await jobRow(id))?.archivedAt).toBeNull();
    expect(await auditFor(id, "job_archived")).toHaveLength(1);
    expect(await auditFor(id, "job_restored")).toHaveLength(1);
  });

  it("archiving twice writes one audit row", async () => {
    const id = await job();
    await setJobArchived(id, true);
    expect(await setJobArchived(id, true)).toEqual({ ok: true, message: "The job is already archived." });
    expect(await auditFor(id, "job_archived")).toHaveLength(1);
  });
});

describe("delete", () => {
  it("a job nobody was invited to is deleted, with an audit row that keeps its title", async () => {
    const id = await job({ status: "draft", title: "Temp Role" });
    expect(await deleteJob(id)).toEqual({ ok: true, message: "Job deleted." });
    expect(await jobRow(id)).toBeUndefined();
    expect(await auditFor(id, "job_deleted")).toMatchObject([{ detail: "Temp Role" }]);
  });

  it("a job with candidates is refused, even when every candidate's data was erased: it is archived instead", async () => {
    const id = await job();
    const { candidate } = await invite(id);
    expect(await deleteJob(id)).toEqual({ ok: false, error: "Candidates were invited to this job, so it cannot be deleted. Archive it instead." });
    expect(await withdrawInvite(candidate.id)).toMatchObject({ ok: true });
    expect(await deleteJob(id)).toMatchObject({ ok: false });
    expect(await jobRow(id)).toBeDefined();
    expect(await auditFor(id, "job_deleted")).toHaveLength(0);
  });
});

describe("invitee edit", () => {
  it("a name change keeps the link that was sent", async () => {
    const id = await job();
    const { candidate, token } = await invite(id);
    const r = await updateInvitee(null, form({ candidateId: candidate.id, name: "Samantha Lee", email: candidate.email }));
    expect(r).toEqual({ ok: true, message: "Details saved." });
    expect((await row(candidate.id)).name).toBe("Samantha Lee");
    expect((await findByToken(db, token))?.id).toBe(candidate.id);
    expect(await auditFor(id, "invite_updated")).toMatchObject([{ candidateId: candidate.id, detail: "name" }]);
  });

  it("an email change voids the old link and returns a new one for the new address", async () => {
    const id = await job();
    const { candidate, token } = await invite(id);
    const r = await updateInvitee(null, form({ candidateId: candidate.id, name: candidate.name, email: "new.address@example.com" }));
    if (!r.ok || !r.link) throw new Error(`no link: ${JSON.stringify(r)}`);
    expect((await row(candidate.id)).email).toBe("new.address@example.com");
    expect(await findByToken(db, token)).toBeUndefined();
    expect((await findByToken(db, tokenOf(r.link.link)))?.id).toBe(candidate.id);
    expect(await auditFor(id, "invite_updated")).toMatchObject([{ detail: "email" }]);
  });

  it("a started interview is refused and keeps its details", async () => {
    const id = await job();
    const { candidate, token } = await invite(id);
    expect((await consumeInvite(db, token, { state: initialState() })).ok).toBe(true);
    const r = await updateInvitee(null, form({ candidateId: candidate.id, name: "Someone Else", email: "else@example.com" }));
    expect(r).toEqual({ ok: false, error: "This interview has already started, so the name and email can no longer be changed." });
    expect(await row(candidate.id)).toMatchObject({ name: "Sam Lee", email: candidate.email });
    expect(await auditFor(id, "invite_updated")).toHaveLength(0);
  });

  it("invalid input is refused", async () => {
    const id = await job();
    const { candidate } = await invite(id);
    expect(await updateInvitee(null, form({ candidateId: candidate.id, name: "Sam Lee", email: "not-an-email" }))).toEqual({ ok: false, error: "Enter a valid email" });
    expect(await updateInvitee(null, form({ candidateId: candidate.id, name: "S", email: candidate.email }))).toEqual({ ok: false, error: "Enter the candidate's name" });
    expect(await updateInvitee(null, form({ candidateId: "missing", name: "Sam Lee", email: candidate.email }))).toEqual({ ok: false, error: "Invite not found." });
  });

  it("a multi-stage applicant is one person: every stage gets the new details, and none once a stage has started", async () => {
    const stages = stagePresets(GUIDE).find((p) => p.id === "three")!.stages;
    const id = await job({ stageMode: "scheduled", stages });
    const start = Date.now() + D;
    const windows = stages.map((s, i) => ({ stageId: s.id, openAt: start + i * 3 * D, closeAt: start + i * 3 * D + 2 * D }));
    const created = await inviteApplicantCore(db, id, { name: "Ada Stage", email: email(), windows, timeZone: "UTC" }, { actor: "rec@example.com", base: "https://example.test" });
    const { applicationId, firstLink } = created;
    if (!created.ok || !applicationId || !firstLink) throw new Error(`invite failed: ${JSON.stringify(created)}`);
    const sessions = (await db.select().from(candidates).where(eq(candidates.applicationId, applicationId))).sort((a, b) => a.stageIndex - b.stageIndex);
    expect(sessions).toHaveLength(3);

    const r = await updateInvitee(null, form({ candidateId: sessions[0]!.id, name: "Ada Lovelace", email: "ada@example.com" }));
    if (!r.ok || !r.link) throw new Error(`no link: ${JSON.stringify(r)}`);
    for (const s of sessions) expect(await row(s.id)).toMatchObject({ name: "Ada Lovelace", email: "ada@example.com" });
    expect(await findByToken(db, tokenOf(firstLink))).toBeUndefined();

    // Stage 1 opens tomorrow; the candidate starting it is written as the start route would leave it.
    expect(r.link.link).toMatch(/^https:\/\/example\.test\/i\//);
    await db.update(candidates).set({ status: "started", startedAt: new Date(), tokenConsumedAt: new Date() }).where(eq(candidates.id, sessions[0]!.id));
    expect(await updateInvitee(null, form({ candidateId: sessions[1]!.id, name: "Ada Again", email: "ada@example.com" }))).toMatchObject({ ok: false });
    for (const s of sessions) expect((await row(s.id)).name).toBe("Ada Lovelace");
  });
});

describe("invitee withdraw", () => {
  it("an unused invite is withdrawn: the link dies and the person's details are erased, with audit rows under a pseudonym", async () => {
    const id = await job();
    const { candidate, token } = await invite(id);
    expect(await withdrawInvite(candidate.id)).toMatchObject({ ok: true });
    expect(await row(candidate.id)).toMatchObject({ name: "Deleted candidate", email: "deleted@invalid", deletedAt: expect.any(Date) });
    expect((await consumeInvite(db, token, { state: initialState() })).ok).toBe(false);
    const [withdrawn] = await auditFor(id, "invite_withdrawn");
    const [erased] = await auditFor(id, "candidate_data_deleted");
    expect(withdrawn?.candidateId).toMatch(/^erased_/);
    expect(erased).toMatchObject({ actor: "rec@example.com", detail: "invite withdrawn by recruiter" });
    expect(await withdrawInvite(candidate.id)).toEqual({ ok: false, error: "Invite not found." });
  });

  it("a started interview is not withdrawn: its data stays until deleted from the candidate's page", async () => {
    const id = await job();
    const { candidate, token } = await invite(id);
    expect((await consumeInvite(db, token, { state: initialState() })).ok).toBe(true);
    expect(await withdrawInvite(candidate.id)).toEqual({ ok: false, error: "This interview has already started. Delete the candidate's data from their page instead." });
    expect(await row(candidate.id)).toMatchObject({ name: "Sam Lee", deletedAt: null });
  });

  it("withdrawing a multi-stage applicant erases the whole application", async () => {
    const stages = stagePresets(GUIDE).find((p) => p.id === "three")!.stages;
    const id = await job({ stageMode: "gated", stages });
    const created = await inviteApplicantCore(db, id, { name: "Gia Gated", email: email() }, { actor: "rec@example.com", base: "https://example.test" });
    const { applicationId } = created;
    if (!created.ok || !applicationId) throw new Error(`invite failed: ${JSON.stringify(created)}`);
    const [first] = await db.select().from(candidates).where(eq(candidates.applicationId, applicationId));
    expect(await withdrawInvite(first!.id)).toMatchObject({ ok: true });
    expect((await db.select().from(applications).where(eq(applications.id, applicationId)))[0]?.deletedAt).toBeInstanceOf(Date);
    expect((await row(first!.id)).deletedAt).toBeInstanceOf(Date);
  });
});
