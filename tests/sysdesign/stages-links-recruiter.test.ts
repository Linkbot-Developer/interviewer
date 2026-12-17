import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { regenerateInviteAction, reopenInterviewAction } from "@/app/dashboard/actions";
import { sendNextLink } from "@/app/dashboard/stages/actions";
import type { Db } from "@/lib/db";
import { applications, candidates, rateLimits } from "@/lib/db/schema";
import { generateToken, hashToken } from "@/lib/invite";
import { initialState } from "@/lib/interview/state";
import { candidateRow } from "../helpers/app-db";
import { jar } from "../helpers/next-request";
import { H, VARIANTS, openLinksDb, seed, signIn, type Variant } from "./stages-links-fixture";

let db: Db;
let seq = 0;

beforeAll(async () => {
  db = await openLinksDb();
});
beforeEach(async () => {
  jar.clear();
  await db.delete(rateLimits);
});

describe("recruiter entry points: regenerate, reopen, sendNextLink", () => {
  const REGEN_OK: Record<Variant, boolean> = {
    open: true, early: true, closed_window: false, confirming: false, pred_held: false, cancelled: false, app_rejected: false, deleted: false, token_expired: true, consumed: false, busy: true,
  };
  for (const v of VARIANTS) {
    it(`regenerate ${v} -> ${REGEN_OK[v] ? "new link" : "refused"}`, async () => {
      await signIn();
      const { id } = await seed(db, v);
      const r = await regenerateInviteAction(id);
      expect(r.ok).toBe(REGEN_OK[v]);
    });
  }
  it("regenerate on a refused stage leaves the old token as it was", async () => {
    await signIn();
    const { id, token } = await seed(db, "cancelled");
    await regenerateInviteAction(id);
    expect((await candidateRow(db, id)).tokenHash).toBe(hashToken(token));
  });

  const REOPEN: [string, Partial<typeof candidates.$inferInsert>, Partial<typeof applications.$inferInsert>, boolean][] = [
    ["started, active application", {}, {}, true],
    ["cancelled stage", { cancelledAt: new Date() }, {}, false],
    ["rejected application", {}, { status: "rejected" }, false],
    ["deleted", { deletedAt: new Date() }, {}, false],
  ];
  for (const [name, patch, appPatch, ok] of REOPEN) {
    it(`reopen: ${name} -> ${ok ? "new link" : "refused"}`, async () => {
      await signIn();
      const n = ++seq;
      await db.insert(applications).values({ id: `rapp${n}`, jobId: "job1", mode: "gated", status: "active", createdAt: new Date(), ...appPatch });
      await db.insert(candidates).values({ id: `rc${n}`, jobId: "job1", name: "n", email: "e", applicationId: `rapp${n}`, tokenHash: hashToken(generateToken()), tokenExpiresAt: new Date(Date.now() + H), createdAt: new Date(), status: "started", startedAt: new Date(), lastSeenAt: new Date(), tokenConsumedAt: new Date(), sessionHash: hashToken("k"), state: initialState(), ...patch });
      expect((await reopenInterviewAction(`rc${n}`)).ok).toBe(ok);
    });
  }

  it("sendNextLink: one link per unsent stage, then 'already issued'; never for planned, cancelled, rejected or expired stages", async () => {
    await signIn();
    const open = await seed(db, "open");
    await db.update(candidates).set({ linkIssuedAt: null }).where(eq(candidates.id, open.id));
    const first = await sendNextLink(open.id);
    expect(first.ok).toBe(true);
    expect(first.link).toMatch(/\/i\//);
    const second = await sendNextLink(open.id);
    expect(second).toMatchObject({ ok: false, error: expect.stringMatching(/already issued/i) });
    for (const v of ["cancelled", "app_rejected", "token_expired", "closed_window", "confirming", "deleted"] as const) {
      const s = await seed(db, v);
      await db.update(candidates).set({ linkIssuedAt: null }).where(eq(candidates.id, s.id));
      const r = await sendNextLink(s.id);
      expect(r.ok, v).toBe(false);
      expect(r.link, v).toBeUndefined();
    }
  });
});
