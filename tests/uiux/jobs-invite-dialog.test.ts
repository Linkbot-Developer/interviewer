import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InviteDialog } from "@/components/jobs/invite-dialog";

vi.mock("@/app/dashboard/actions", () => ({ createInviteAction: vi.fn() }));
vi.mock("@/app/dashboard/invites/actions", () => ({ adjustInvite: vi.fn(), updateInvitee: vi.fn(), withdrawInvite: vi.fn() }));

const out = renderToStaticMarkup(h(InviteDialog, { jobId: "job1", description: "Creates an interview link for each person." }));

describe("the job page's Invite dialog", () => {
  it("offers one primary Invite button", () => {
    expect(out).toMatch(/<button[^>]*ui-btn-primary[^>]*>[\s\S]*?Invite<\/button>/);
  });

  it("is a native dialog named by its title and described by the sentence passed in", () => {
    expect(out).toContain("<dialog");
    expect(out).toContain("Invite candidates");
    expect(out).toContain("Creates an interview link for each person.");
    expect(out).toMatch(/aria-labelledby="[^"]+"/);
    expect(out).toMatch(/aria-describedby="[^"]+"/);
  });

  it("keeps the invite panel mounted inside it, so links created in this visit survive closing", () => {
    expect(out).toContain("Candidate name");
  });
});
