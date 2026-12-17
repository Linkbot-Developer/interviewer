import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => (await import("../helpers/next-request")).nextServer(await importOriginal<typeof import("next/server")>()));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { requireRecruiter } from "@/lib/auth";
import { rateLimits } from "@/lib/db/schema";
import { POST as heartbeatPost } from "@/app/api/interview/heartbeat/route";
import { POST as endPost } from "@/app/api/interview/end/route";
import { GET as healthGet } from "@/app/api/health/route";
import { afterState } from "../helpers/next-request";
import { ENV_EMAIL, db, lease, signInEnv, startedCandidate, useOpsDb } from "./p2-ops-fixture";

useOpsDb();

describe("maintenance hooks", () => {
  it("heartbeat, end and health each schedule one candidate-side run and still answer", async () => {
    await startedCandidate();
    expect((await heartbeatPost()).status).toBe(200);
    expect(afterState.callbacks).toHaveLength(1);

    afterState.callbacks = [];
    expect((await healthGet()).status).toBe(200);
    expect(afterState.callbacks).toHaveLength(1);

    afterState.callbacks = [];
    await db.delete(rateLimits);
    expect((await endPost()).status).toBe(200);
    expect(afterState.callbacks.length).toBeGreaterThanOrEqual(1);
    expect(await lease("candidate")).toHaveLength(0);
    for (const cb of afterState.callbacks) await cb();
    expect(await lease("candidate")).toHaveLength(1);
  });

  it("the responses do not depend on after() working", async () => {
    await startedCandidate();
    afterState.throws = true;
    expect((await heartbeatPost()).status).toBe(200);
    expect((await healthGet()).status).toBe(200);
    expect((await endPost()).status).toBe(200);
  });

  it("requireRecruiter schedules a recruiter-side run and is not affected by it", async () => {
    await signInEnv();
    afterState.callbacks = [];
    expect((await requireRecruiter()).email).toBe(ENV_EMAIL);
    expect(afterState.callbacks).toHaveLength(1);
    await afterState.callbacks[0]!();
    expect(await lease("recruiter")).toHaveLength(1);
    expect(await lease("candidate")).toHaveLength(0);
    afterState.throws = true;
    expect((await requireRecruiter()).email).toBe(ENV_EMAIL);
  });

  it("a signed-out visitor does not trigger maintenance", async () => {
    await expect(requireRecruiter()).rejects.toThrow("REDIRECT:/login");
    expect(afterState.callbacks).toHaveLength(0);
  });
});
