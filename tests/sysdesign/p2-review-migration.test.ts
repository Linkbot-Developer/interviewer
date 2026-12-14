import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { describe, expect, it } from "vitest";

const full = path.join(process.cwd(), "drizzle");

/** A copy of the migrations folder that stops after `lastTag`. */
function foldersUpTo(lastTag: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-mig-"));
  mkdirSync(path.join(dir, "meta"));
  const journal = JSON.parse(readFileSync(path.join(full, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const cut = journal.entries.findIndex((e) => e.tag.startsWith(lastTag));
  expect(cut).toBeGreaterThanOrEqual(0);
  const kept = journal.entries.slice(0, cut + 1);
  writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: kept }));
  for (const e of kept) cpSync(path.join(full, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

/** The driver wraps the SQLite message in `cause`. */
async function refusal(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    const err = e as Error & { cause?: Error };
    return `${err.message} ${err.cause?.message ?? ""}`;
  }
  return "";
}

describe("migration 0009 (review tables)", () => {
  it("applies on a database already at 0008 that holds data, and keeps that data", async () => {
    const dbFile = path.join(mkdtempSync(path.join(tmpdir(), "interviewer-mig-db-")), "t.db");
    const db = drizzle({ connection: { url: `file:${dbFile}` } });
    await migrate(db, { migrationsFolder: foldersUpTo("0008") });
    const now = Date.now();
    await db.run(sql`INSERT INTO jobs (id, title, description, seniority, length_minutes, language, status, guide, guide_source, created_at, updated_at)
      VALUES ('j1', 'Old job', 'd', 'Senior', 30, 'en-US', 'published', '{}', 'template', ${now}, ${now})`);
    await db.run(sql`INSERT INTO candidates (id, job_id, name, email, token_hash, token_expires_at, created_at, reviewer_scores)
      VALUES ('c1', 'j1', 'Old Person', 'old@example.com', 'h1', ${now}, ${now}, '{"a":4}')`);

    await migrate(db, { migrationsFolder: full });

    const job = (await db.all(sql`SELECT review_mode AS mode FROM jobs WHERE id = 'j1'`))[0] as { mode: string };
    expect(job.mode).toBe("rate_first");
    const cand = (await db.all(sql`SELECT name, reviewer_scores AS rs, second_rating AS sr, second_rating_draw AS d FROM candidates WHERE id = 'c1'`))[0] as Record<string, unknown>;
    expect(cand).toEqual({ name: "Old Person", rs: '{"a":4}', sr: null, d: null });
    // A second run is a no-op.
    await migrate(db, { migrationsFolder: full });
  });

  it("refuses to update a rating or an AI-view row, but allows insert and delete", async () => {
    const dbFile = path.join(mkdtempSync(path.join(tmpdir(), "interviewer-mig-db-")), "t.db");
    const db = drizzle({ connection: { url: `file:${dbFile}` } });
    await migrate(db, { migrationsFolder: full });
    const now = Date.now();
    await db.run(sql`INSERT INTO jobs (id, title, description, seniority, length_minutes, language, status, guide, guide_source, created_at, updated_at) VALUES ('j1','t','d','s',30,'en-US','published','{}','template',${now},${now})`);
    await db.run(sql`INSERT INTO candidates (id, job_id, name, email, token_hash, token_expires_at, created_at) VALUES ('c1','j1','n','e','h',${now},${now})`);
    await db.run(sql`INSERT INTO ratings (id, candidate_id, job_id, competency_id, score, rater_email, role, created_at) VALUES ('r1','c1','j1','a',3,'x@example.com','first',${now})`);
    await db.run(sql`INSERT INTO ai_views (id, candidate_id, viewer_key, first_at) VALUES ('v1','c1','email:x@example.com',${now})`);
    expect(await refusal(db.run(sql`UPDATE ratings SET score = 5 WHERE id = 'r1'`))).toMatch(/append-only/);
    expect(await refusal(db.run(sql`UPDATE ai_views SET first_at = 0 WHERE id = 'v1'`))).toMatch(/append-only/);
    await db.run(sql`DELETE FROM ratings WHERE id = 'r1'`);
    const left = (await db.all(sql`SELECT count(*) AS n FROM ratings`))[0] as { n: number };
    expect(left.n).toBe(0);
  });
});
