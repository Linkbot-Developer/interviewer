import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NAV, isCurrentSection } from "@/components/shell/main-nav";
import { SetupList, SetupNotes, buildSetupNotes, type SetupInput } from "@/components/shell/setup-notes";
import { recordingReadiness } from "@/lib/recording/availability";

/** Every reason the server gives for not recording, from a server with nothing set up. */
function recordingGaps() {
  const vars = ["RECORDING_APPROVED_AT", "RECORDING_STORE", "R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "ELEVENLABS_API_KEY", "AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN", "SESSION_SECRET", "FFMPEG_SHIPPED", "FFMPEG_PATH"];
  const before = vars.map((k) => [k, process.env[k]] as const);
  for (const k of vars) delete process.env[k];
  // R2 asked for but not configured (outside production the store would otherwise default to disk).
  process.env.RECORDING_STORE = "r2";
  process.env.FFMPEG_PATH = "/nonexistent/ffmpeg";
  try {
    const gaps = recordingReadiness().missing;
    expect(gaps).toHaveLength(5);
    return gaps;
  } finally {
    for (const [k, v] of before) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

// The conditions are the ones dashboard/layout.tsx used for its banners; only the words changed.
const healthy: SetupInput = { interviewsOff: false, demo: false, appUrlMissing: false, privacyContactMissing: false, serverSpeechMissing: false, avatarDegraded: false, recordingMissing: [] };
const ids = (input: Partial<SetupInput>) => buildSetupNotes({ ...healthy, ...input }).map((n) => n.id);

describe("buildSetupNotes", () => {
  it("is empty when nothing needs setting up", () => {
    expect(buildSetupNotes(healthy)).toEqual([]);
  });

  it("shows one note per condition, in the order the banners had", () => {
    const all = ids({ interviewsOff: true, appUrlMissing: true, privacyContactMissing: true, serverSpeechMissing: true, avatarDegraded: true, recordingMissing: ["legal sign-off is not recorded"] });
    expect(all).toEqual(["interviews-off", "recording", "app-url", "privacy-contact", "speech", "avatar"]);
  });

  it("demo mode and interviews-off exclude each other (they were an if / else if)", () => {
    expect(ids({ interviewsOff: true, demo: true })).toEqual(["interviews-off"]);
    expect(ids({ demo: true })).toEqual(["demo"]);
  });

  it("uses the approved wording and keeps environment-variable names out of it", () => {
    const recordingMissing = recordingGaps().map((m) => m.reason);
    const text = buildSetupNotes({ interviewsOff: true, demo: false, appUrlMissing: true, privacyContactMissing: true, serverSpeechMissing: true, avatarDegraded: true, recordingMissing }).map((n) => n.text).join("\n");
    expect(text).toContain("AI interviews are not being recorded: legal sign-off is not recorded; no recording storage is connected");
    expect(text).toContain("Interviews are off because no AI model is connected. You cannot invite candidates yet. Ask your administrator to connect a model or turn on demo mode.");
    expect(text).toContain("Invite links cannot be made yet because the site address is not set. Ask your administrator.");
    expect(text).toContain("No contact for candidate data requests is set. Candidates see “contact the recruiter” instead.");
    expect(text).toContain("No speech service is connected, so the interviewer uses the browser's built-in voice.");
    expect(text).toContain("The video avatar is not fully set up, so candidates see the animated portrait.");
    expect(text).not.toMatch(/[A-Z]{3,}_[A-Z_]+/);
  });

  it("links to Settings where the approved wording does", () => {
    const notes = buildSetupNotes({ ...healthy, demo: true, privacyContactMissing: true });
    expect(notes.find((n) => n.id === "demo")?.link).toEqual({ label: "Details in Settings", href: "/dashboard/settings" });
    expect(notes.find((n) => n.id === "privacy-contact")?.link).toEqual({ label: "Add it in Settings", href: "/dashboard/settings" });
  });

  it("ranks interviews-off and unrecorded interviews as problems, setup gaps as attention, fallbacks as info", () => {
    const tier = (input: Partial<SetupInput>) => buildSetupNotes({ ...healthy, ...input })[0]?.tier;
    expect(tier({ interviewsOff: true })).toBe("problem");
    expect(tier({ recordingMissing: ["ffmpeg is not available on the server"] })).toBe("problem");
    expect(tier({ demo: true })).toBe("attention");
    expect(tier({ privacyContactMissing: true })).toBe("attention");
    expect(tier({ serverSpeechMissing: true })).toBe("info");
    expect(tier({ avatarDegraded: true })).toBe("info");
  });
});

describe("SetupNotes", () => {
  const render = (input: Partial<SetupInput>) => renderToStaticMarkup(h(SetupNotes, { ...healthy, ...input }));

  it("renders nothing when there is nothing to set up", () => {
    expect(render({})).toBe("");
  });

  // Wave 5: one quiet line "Setup needed (n)" that links to Settings (was a disclosure listing the notes).
  it("is one line with a count, linking to Settings, with no box and no list", () => {
    const out = render({ demo: true, privacyContactMissing: true });
    expect(out).toContain("Setup needed (2)");
    expect(out).toContain('href="/dashboard/settings"');
    expect(out).not.toContain("<details");
    expect(out).not.toContain("<ul");
    expect(out).not.toContain("Demo mode");
  });

  it("counts a single note the same way", () => {
    expect(render({ privacyContactMissing: true })).toContain("Setup needed (1)");
  });

  it("stays a polite live region, as the banners were", () => {
    expect(render({ demo: true })).toContain('role="status"');
  });

  it("takes the tone of its most serious note", () => {
    expect(render({ interviewsOff: true, serverSpeechMissing: true })).toContain('data-tone="problem"');
    expect(render({ serverSpeechMissing: true })).toContain('data-tone="info"');
    expect(render({ demo: true, serverSpeechMissing: true })).toContain('data-tone="attention"');
  });
});

describe("SetupList (the full list, in Settings)", () => {
  const list = (input: Partial<SetupInput>) => renderToStaticMarkup(h(SetupList, { ...healthy, ...input }));

  it("renders nothing when there is nothing to set up", () => {
    expect(list({})).toBe("");
  });

  it("lists every note with its approved wording, in a note of the right tier", () => {
    const out = list({ interviewsOff: true, privacyContactMissing: true, serverSpeechMissing: true });
    expect(out).toContain("Interviews are off because no AI model is connected.");
    expect(out).toContain("No contact for candidate data requests is set.");
    expect(out).toContain("No speech service is connected");
    expect(out).toContain("ui-note-problem");
    expect(out).toContain("ui-note-attention");
    expect(out.match(/<li/g)).toHaveLength(3);
  });
});

describe("main navigation", () => {
  it("lists Dashboard, Audit, Settings in that order (Wave 5: 'Audit log' is now 'Audit')", () => {
    expect(NAV.map((n) => n.label)).toEqual(["Dashboard", "Audit", "Settings"]);
  });

  it("marks the dashboard as current for the dashboard and everything under jobs and candidates", () => {
    for (const p of ["/dashboard", "/dashboard/jobs/j1", "/dashboard/candidates/c1", "/dashboard/jobs/new"]) {
      expect(isCurrentSection(p, "/dashboard")).toBe(true);
      expect(isCurrentSection(p, "/dashboard/audit")).toBe(false);
      expect(isCurrentSection(p, "/dashboard/settings")).toBe(false);
    }
  });

  it("marks Settings current for its pages, including Users", () => {
    expect(isCurrentSection("/dashboard/settings", "/dashboard/settings")).toBe(true);
    expect(isCurrentSection("/dashboard/settings/users", "/dashboard/settings")).toBe(true);
    expect(isCurrentSection("/dashboard/settings/users", "/dashboard")).toBe(false);
  });

  it("marks the audit log current only on its page", () => {
    expect(isCurrentSection("/dashboard/audit", "/dashboard/audit")).toBe(true);
    expect(isCurrentSection("/dashboard/audit", "/dashboard")).toBe(false);
  });
});
