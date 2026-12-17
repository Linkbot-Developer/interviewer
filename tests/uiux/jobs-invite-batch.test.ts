import { describe, expect, it, vi } from "vitest";
import { aiInviteInput, batchBlocker, blankRow, createBatch, NETWORK_ERROR, rowProblem, type InviteRow } from "@/components/jobs/invite-batch";
import type { InviteResult } from "@/app/dashboard/actions";

const row = (id: string, name: string, email: string, extra: Partial<InviteRow> = {}): InviteRow => ({ ...blankRow(id), name, email, ...extra });
const ok = (name: string): InviteResult => ({ ok: true, link: `https://x.test/i/${name}`, name, expiresAt: Date.UTC(2026, 11, 21) });

describe("rowProblem", () => {
  it("needs a name of two characters and a valid email", () => {
    expect(rowProblem(row("a", "Aisha", "aisha@example.com"))).toBeNull();
    expect(rowProblem(row("a", "", "aisha@example.com"))).toBe("name");
    expect(rowProblem(row("a", "A", "aisha@example.com"))).toBe("name");
    expect(rowProblem(row("a", "Aisha", ""))).toBe("email");
    expect(rowProblem(row("a", "Aisha", "aisha@"))).toBe("email");
    expect(rowProblem(row("a", " Aisha ", " aisha@example.com "))).toBeNull();
  });
});

describe("batchBlocker", () => {
  it("names the first thing to fix, in words, and is null when every row is ready", () => {
    expect(batchBlocker([row("a", "Aisha", "aisha@example.com"), row("b", "Ben", "ben@example.com")])).toBeNull();
    expect(batchBlocker([row("a", "Aisha", "aisha@example.com"), row("b", "", "ben@example.com")])).toBe("Enter a name for person 2.");
    expect(batchBlocker([row("a", "Aisha", "nope")])).toBe("Enter a valid email for person 1.");
    expect(batchBlocker([row("a", "", ""), row("b", "Ben", "")])).toBe("Enter a name for person 1.");
  });
});

describe("createBatch", () => {
  it("creates one link per row, in order, one at a time", async () => {
    const order: string[] = [];
    let running = 0;
    let overlap = false;
    const create = vi.fn(async (r: InviteRow) => {
      running += 1;
      if (running > 1) overlap = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(r.name);
      running -= 1;
      return ok(r.name);
    });
    const out = await createBatch([row("a", "Aisha", "a@example.com"), row("b", "Ben", "b@example.com"), row("c", "Chen", "c@example.com")], create);
    expect(order).toEqual(["Aisha", "Ben", "Chen"]);
    expect(overlap).toBe(false);
    expect(out.created.map((c) => c.row.id)).toEqual(["a", "b", "c"]);
    expect(out.failed).toEqual([]);
  });

  it("keeps the others when one fails, and says why under that row", async () => {
    const create = async (r: InviteRow): Promise<InviteResult> => (r.name === "Ben" ? { ok: false, error: "Publish the guide before inviting candidates." } : ok(r.name));
    const out = await createBatch([row("a", "Aisha", "a@example.com"), row("b", "Ben", "b@example.com"), row("c", "Chen", "c@example.com")], create);
    expect(out.created.map((c) => c.row.name)).toEqual(["Aisha", "Chen"]);
    expect(out.failed).toEqual([{ row: expect.objectContaining({ id: "b" }), error: "Publish the guide before inviting candidates." }]);
  });

  it("treats a thrown error as that row's failure and carries on", async () => {
    const create = async (r: InviteRow): Promise<InviteResult> => {
      if (r.name === "Aisha") throw new Error("network down");
      return ok(r.name);
    };
    const out = await createBatch([row("a", "Aisha", "a@example.com"), row("b", "Ben", "b@example.com")], create);
    expect(out.created).toHaveLength(1);
    expect(out.failed[0]).toMatchObject({ row: { id: "a" }, error: NETWORK_ERROR });
  });

  it("reports progress before each row so the status line can say 'Creating link 2 of 3'", async () => {
    const seen: [number, number][] = [];
    await createBatch([row("a", "Aisha", "a@example.com"), row("b", "Ben", "b@example.com"), row("c", "Chen", "c@example.com")], async (r) => ok(r.name), (n, total) => seen.push([n, total]));
    expect(seen).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it("sends each row's own adjustments and nobody else's", async () => {
    const sent: Pick<InviteRow, "name" | "timeFactor">[] = [];
    await createBatch(
      [row("a", "Aisha", "a@example.com"), row("b", "Ben", "b@example.com", { timeFactor: 125 }), row("c", "Chen", "c@example.com", { timeFactor: 200 })],
      async (r) => {
        sent.push({ name: r.name, timeFactor: r.timeFactor });
        return ok(r.name);
      },
    );
    expect(sent).toEqual([
      { name: "Aisha", timeFactor: 100 },
      { name: "Ben", timeFactor: 125 },
      { name: "Chen", timeFactor: 200 },
    ]);
  });
});

describe("timing for an AI interview", () => {
  const timing = { kind: "fixed" as const, at: "2027-03-02T09:30", windows: [{ from: "", to: "" }], expiresOn: "2027-03-09" };
  const a = row("a", "  Aisha ", " a@example.com ", { timing });

  it("sends no timing for a staged job's row", () => {
    expect(aiInviteInput(a, false)).toEqual({ name: "Aisha", email: "a@example.com", timeFactor: 100, kind: "ai" });
  });

  it("sends a set time and the expiry as instants, and asks for no server-sent invitation", () => {
    expect(aiInviteInput(a, true)).toEqual({
      name: "Aisha",
      email: "a@example.com",
      timeFactor: 100,
      kind: "ai",
      timing: { kind: "fixed", at: new Date("2027-03-02T09:30").toISOString() },
      expiresAt: new Date("2027-03-09T23:59:59").toISOString(),
    });
  });

  it("sends pick windows as instants, and any time as itself", () => {
    const pick = aiInviteInput({ ...a, timing: { ...timing, kind: "pick", windows: [{ from: "2027-03-03T09:00", to: "2027-03-03T12:00" }] } }, true);
    expect(pick).toMatchObject({ timing: { kind: "pick", windows: [{ from: new Date("2027-03-03T09:00").toISOString(), to: new Date("2027-03-03T12:00").toISOString() }] } });
    expect(aiInviteInput({ ...a, timing: { ...timing, kind: "anytime" } }, true)).toMatchObject({ timing: { kind: "anytime" } });
  });

  it("blocks the button, naming the person, when their timing is incomplete", () => {
    const b = row("b", "Ben", "b@example.com");
    expect(batchBlocker([a, b])).toBeNull();
    expect(batchBlocker([a, { ...b, timing: { ...b.timing, kind: "fixed" } }])).toBe("Pick a date and time for person 2.");
    expect(batchBlocker([a, { ...b, timing: { ...b.timing, kind: "pick" } }])).toBe("Give each window a start and an end for person 2.");
    expect(batchBlocker([{ ...a, timing: { ...timing, expiresOn: "" } }])).toBe("Pick the date the link stops working for person 1.");
  });
});
