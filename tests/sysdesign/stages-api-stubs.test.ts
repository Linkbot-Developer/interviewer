import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { getApplicationView, getPipeline, loadStageContext } from "@/lib/stages/api";
import * as actions from "@/app/dashboard/stages/actions";

// b1 step 1: the final signatures t78 codes against must exist and must never throw.
let db: Db;
beforeAll(async () => {
  db = await openDb(`file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-stages-api-")), "t.db")}`);
});

describe("stage loaders (signatures for the UI)", () => {
  it("getPipeline returns an array for an unknown job", async () => {
    expect(await getPipeline(db, "nope", { email: "a@example.com" })).toEqual([]);
  });
  it("getApplicationView returns null for an unknown application", async () => {
    expect(await getApplicationView(db, "nope", { email: "a@example.com" })).toBeNull();
  });
  it("loadStageContext is undefined for a row without an application", async () => {
    expect(await loadStageContext(db, { id: "x", applicationId: null, stageIndex: 0 } as never)).toBeUndefined();
  });
});

describe("stage actions are exported with the agreed names", () => {
  it("exports every action", () => {
    for (const name of ["advanceStage", "holdStage", "rejectStage", "shortlistStage", "sendNextLink", "rescheduleStage", "cancelStage", "saveJobStages", "inviteApplicant"]) {
      expect(typeof (actions as Record<string, unknown>)[name], name).toBe("function");
    }
  });
});
