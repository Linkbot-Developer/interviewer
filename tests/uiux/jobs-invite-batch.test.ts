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
    const sent: Pick<InviteRow, "name" | "timeFactor" | "allowText">[] = [];
    await createBatch(
      [row("a", "Aisha", "a@example.com"), row("b", "Ben", "b@example.com", { timeFactor: 125 }), row("c", "Chen", "c@example.com", { allowText: true })],
      async (r) => {
        sent.push({ name: r.name, timeFactor: r.timeFactor, allowText: r.allowText });
        return ok(r.name);
      },
    );
    expect(sent).toEqual([
      { name: "Aisha", timeFactor: 100, allowText: false },
      { name: "Ben", timeFactor: 125, allowText: false },
      { name: "Chen", timeFactor: 100, allowText: true },
    ]);
  });
});

describe("calendar invitation for an AI interview", () => {
  const a = row("a", "  Aisha ", " a@example.com ", { startsAt: "2027-03-02T09:30" });

  it("sends nothing about time unless an invitation is asked for", () => {
    expect(aiInviteInput(a, false, "Asia/Singapore")).toEqual({ name: "Aisha", email: "a@example.com", timeFactor: 100, allowText: false, kind: "ai" });
  });

  it("sends the instant, the zone and the flag when it is asked for", () => {
    const out = aiInviteInput(a, true, "Asia/Singapore");
    expect(out).toMatchObject({ name: "Aisha", sendInvitation: true, timeZone: "Asia/Singapore", kind: "ai" });
    expect(out).toHaveProperty("startsAt", new Date("2027-03-02T09:30").toISOString());
  });

  it("falls back to the link-only invite for a row without a time", () => {
    expect(aiInviteInput({ ...a, startsAt: "" }, true, "UTC")).not.toHaveProperty("sendInvitation");
  });

  it("blocks the button, naming the person, when a time is missing", () => {
    const rows = [a, row("b", "Ben", "b@example.com")];
    expect(batchBlocker(rows, { needsTime: true })).toBe("Pick a date and time for person 2, or turn the calendar invitation off.");
    expect(batchBlocker(rows)).toBeNull();
    expect(batchBlocker([a, { ...rows[1]!, startsAt: "2027-03-02T10:30" }], { needsTime: true })).toBeNull();
  });
});
