import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const squash = (s: string) => s.replace(/`/g, "").replace(/--[^\n]*/g, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();
const TOMBSTONE_REPAIR = "update applications set stages = null, closed_at = null, purge_after = null, idempotency_key = null where deleted_at is not null";

describe("replay.mjs repair SQL equals the migration's backfill SQL", () => {
  const migration = readFileSync(path.join(root, "drizzle/0011_stages_applications.sql"), "utf8");
  const replay = readFileSync(path.join(root, ".mission/stages/artifacts/replay.mjs"), "utf8");
  const migrationStatements = migration.split("--> statement-breakpoint").map(squash);
  const replayBlock = /const REPAIR_SQL = \[([\s\S]*?)\n\];/.exec(replay)![1]!;
  const replayStatements = [...replayBlock.matchAll(/`([\s\S]*?)`/g)].map((m) => squash(m[1]!));

  it("finds both statements in each", () => {
    expect(replayStatements).toHaveLength(2);
  });
  it("each replay statement appears verbatim (whitespace and quoting aside) in the migration", () => {
    for (const statement of replayStatements) expect(migrationStatements.some((m) => m.includes(statement)), statement.slice(0, 60)).toBe(true);
  });
  it("the tombstone repair in 0012 is the sweep's statement", () => {
    const m12 = squash(readFileSync(path.join(root, "drizzle/0012_stages_link_issued.sql"), "utf8"));
    expect(m12).toContain(TOMBSTONE_REPAIR);
    expect(squash(replay)).toContain(TOMBSTONE_REPAIR);
  });
});
