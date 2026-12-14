import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/db";

// b1 step 2: migration 0011 (design-v2 D1). Additive; applications has no identity columns; partial unique index;
// every existing candidate row gets one combined application; old code that keeps inserting rows is tolerated.

const root = path.resolve(import.meta.dirname, "../..");
const tmp = () => mkdtempSync(path.join(tmpdir(), "interviewer-stages-mig-"));
const columns = async (db: Awaited<ReturnType<typeof openDb>>, table: string) => (await db.all<{ name: string }>(sql.raw(`PRAGMA table_info(${table})`))).map((r) => r.name);

describe("migration 0011: shape", () => {
  it("adds the stage columns to jobs and candidates and creates applications without identity columns", async () => {
    const db = await openDb(`file:${path.join(tmp(), "t.db")}`);
    expect(await columns(db, "jobs")).toEqual(expect.arrayContaining(["stage_mode", "stages"]));
    expect(await columns(db, "candidates")).toEqual(
      expect.arrayContaining(["application_id", "stage_index", "stage_id", "open_at", "close_at", "cancelled_at", "missed_at", "unlocked_at", "unlocked_by"]),
    );
    const app = await columns(db, "applications");
    expect(app.sort()).toEqual(["closed_at", "created_at", "deleted_at", "id", "idempotency_key", "job_id", "mode", "purge_after", "stages", "status"].sort());
    for (const identity of ["name", "email", "token_hash"]) expect(app).not.toContain(identity);
  });

  it("jobs default to combined with no stage plan", async () => {
    const db = await openDb(`file:${path.join(tmp(), "t.db")}`);
    await db.run(sql`INSERT INTO jobs (id, title, description, seniority, length_minutes, language, guide, created_at, updated_at) VALUES ('j', 't', 'd', 's', 30, 'en-US', '{}', 1, 1)`);
    const [row] = await db.all<{ stage_mode: string; stages: string | null }>(sql`SELECT stage_mode, stages FROM jobs WHERE id = 'j'`);
    expect(row).toEqual({ stage_mode: "combined", stages: null });
  });

  it("the partial unique index refuses two live sessions at one stage index, and allows a cancelled one beside a live one", async () => {
    const db = await openDb(`file:${path.join(tmp(), "t.db")}`);
    await db.run(sql`INSERT INTO jobs (id, title, description, seniority, length_minutes, language, guide, created_at, updated_at) VALUES ('j', 't', 'd', 's', 30, 'en-US', '{}', 1, 1)`);
    await db.run(sql`INSERT INTO applications (id, job_id, mode, status, created_at) VALUES ('a', 'j', 'gated', 'active', 1)`);
    const insert = (id: string, idx: number, cancelled: number | null) =>
      db.run(sql`INSERT INTO candidates (id, job_id, name, email, token_hash, token_expires_at, created_at, application_id, stage_index, cancelled_at) VALUES (${id}, 'j', 'n', 'e', ${"h" + id}, 1, 1, 'a', ${idx}, ${cancelled})`);
    await insert("c0", 0, null);
    await insert("c1", 1, 5); // cancelled
    await insert("c1b", 1, null); // re-advance at the same index
    await expect(insert("c1c", 1, null)).rejects.toThrow();
    await expect(insert("c0b", 0, null)).rejects.toThrow();
    await insert("c1d", 1, 6); // a second cancelled row is allowed
  });

  it("an old-code insert after the migration (no application_id) is accepted and defaults to stage 0", async () => {
    const db = await openDb(`file:${path.join(tmp(), "t.db")}`);
    await db.run(sql`INSERT INTO jobs (id, title, description, seniority, length_minutes, language, guide, created_at, updated_at) VALUES ('j', 't', 'd', 's', 30, 'en-US', '{}', 1, 1)`);
    await db.run(sql`INSERT INTO candidates (id, job_id, name, email, token_hash, token_expires_at, created_at) VALUES ('old', 'j', 'n', 'e', 'hold', 1, 1)`);
    const [row] = await db.all<{ application_id: string | null; stage_index: number }>(sql`SELECT application_id, stage_index FROM candidates WHERE id = 'old'`);
    expect(row).toEqual({ application_id: null, stage_index: 0 });
  });
});

describe("migration 0011: backfill replay from a database at 0010", () => {
  async function dbAt0010AndLegacyRows() {
    const dir = tmp();
    const folder = path.join(dir, "drizzle-0010");
    cpSync(path.join(root, "drizzle"), folder, { recursive: true });
    const journalPath = path.join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
    const later = journal.entries.filter((e) => !e.tag.match(/^00(0\d|10)_/));
    expect(later.length).toBeGreaterThan(0); // 0011 exists
    journal.entries = journal.entries.filter((e) => e.tag.match(/^00(0\d|10)_/));
    writeFileSync(journalPath, JSON.stringify(journal));
    for (const e of later) rmSync(path.join(folder, `${e.tag}.sql`));

    const url = `file:${path.join(dir, "legacy.db")}`;
    const db = drizzle({ connection: { url } });
    await migrate(db, { migrationsFolder: folder });
    await db.run(sql`INSERT INTO jobs (id, title, description, seniority, length_minutes, language, guide, created_at, updated_at) VALUES ('j', 't', 'd', 's', 30, 'en-US', '{}', 1, 1)`);
    const ins = (id: string, status: string, decision: string | null, purge: number | null, deleted: number | null, name = "Ada") =>
      db.run(sql`INSERT INTO candidates (id, job_id, name, email, token_hash, token_expires_at, created_at, status, decision, purge_after, deleted_at) VALUES (${id}, 'j', ${name}, ${name + "@example.com"}, ${"h" + id}, 9, 100, ${status}, ${decision}, ${purge}, ${deleted})`);
    await ins("c1", "invited", null, 1000, null);
    await ins("c2", "completed", "reject", 2000, null);
    await ins("c3", "completed", "shortlist", 3000, null);
    await ins("c4", "completed", "hold", 4000, null);
    await ins("c5", "completed", "reject", null, 777, "Deleted candidate");
    await db.run(sql`INSERT INTO ratings (id, candidate_id, job_id, competency_id, score, rater_email, role, created_at) VALUES ('r1', 'c2', 'j', 'x', 3, 'r@example.com', 'first', 1)`);
    const before = await db.all<Record<string, unknown>>(sql`SELECT * FROM candidates ORDER BY id`);
    return { url, before, dir };
  }

  it("gives each existing row one combined application and changes no existing column", async () => {
    const { url, before } = await dbAt0010AndLegacyRows();
    const db = await openDb(url); // applies 0011 to the legacy file
    const apps = await db.all<Record<string, unknown>>(sql`SELECT * FROM applications ORDER BY id`);
    expect(apps).toHaveLength(5);
    const byCandidate = await db.all<{ id: string; application_id: string; stage_index: number; status: string; purge_after: number | null; deleted_at: number | null; mode: string; stages: string | null; job_id: string; created_at: number; closed_at: number | null }>(
      sql`SELECT c.id, c.application_id, c.stage_index, a.status, a.purge_after, a.deleted_at, a.mode, a.stages, a.job_id, a.created_at, a.closed_at FROM candidates c JOIN applications a ON a.id = c.application_id ORDER BY c.id`,
    );
    expect(byCandidate.map((r) => [r.id, r.status, r.purge_after, r.deleted_at, r.mode, r.stages, r.stage_index, r.job_id, r.created_at, r.closed_at])).toEqual([
      ["c1", "active", 1000, null, "combined", null, 0, "j", 100, null],
      ["c2", "rejected", 2000, null, "combined", null, 0, "j", 100, null],
      ["c3", "shortlisted", 3000, null, "combined", null, 0, "j", 100, null],
      ["c4", "active", 4000, null, "combined", null, 0, "j", 100, null],
      ["c5", "rejected", null, 777, "combined", null, 0, "j", 100, null],
    ]);
    // Every pre-existing column of candidates is byte-for-byte what it was.
    const after = await db.all<Record<string, unknown>>(sql`SELECT * FROM candidates ORDER BY id`);
    const newColumns = ["application_id", "stage_index", "stage_id", "open_at", "close_at", "cancelled_at", "missed_at", "unlocked_at", "unlocked_by"];
    for (let i = 0; i < before.length; i++) {
      for (const [k, v] of Object.entries(before[i]!)) expect(after[i]![k], `${before[i]!.id}.${k}`).toEqual(v);
      for (const k of newColumns.filter((c) => !["application_id", "stage_index"].includes(c))) expect(after[i]![k], k).toBeNull();
    }
    // No UPDATE touched the append-only ratings (a trigger would have aborted the migration).
    expect((await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM ratings`))[0]!.n).toBe(1);
    expect((await db.all(sql`PRAGMA foreign_key_check`)).length).toBe(0);
  });

  it("holds no personal data in applications, even for tombstones", async () => {
    const { url } = await dbAt0010AndLegacyRows();
    const db = await openDb(url);
    const dump = JSON.stringify(await db.all(sql`SELECT * FROM applications`));
    expect(dump).not.toMatch(/Ada|example\.com|Deleted candidate|deleted@invalid/);
  });

  it("migrating twice is a no-op", async () => {
    const { url } = await dbAt0010AndLegacyRows();
    await openDb(url);
    const db = await openDb(url);
    expect((await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM applications`))[0]!.n).toBe(5);
  });
});
