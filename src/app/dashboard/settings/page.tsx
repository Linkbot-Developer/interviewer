import { and, count, isNotNull, isNull, lte } from "drizzle-orm";
import { runPurge } from "@/app/dashboard/actions";
import { SettingsForm } from "@/components/settings-form";
import { IntegrationsForm } from "@/components/meetings";
import { Button, LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { SetupList } from "@/components/shell/setup-notes";
import { setupInput } from "@/components/shell/setup-input";
import { Disclosure, Sheet } from "@/components/ui/sheet";
import { CALENDARS, CALENDAR_LABELS, calendarMissing } from "@/lib/meetings/calendar";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { MEETING_PROVIDERS, TRANSCRIPT_SOURCES } from "@/lib/meetings/transcripts";
import type { CalendarProvider } from "@/lib/meetings/types";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { loadSettings } from "@/lib/settings";
import { capabilities, llmBackend, ttsBackend } from "@/lib/env";
import { DEFAULT_ACCENT } from "@/components/ui/accent";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const who = await requireRecruiter();
  const db = await getDb();
  const cfg = await loadSettings(db);
  const [due] = await db
    .select({ n: count() })
    .from(candidates)
    .where(and(isNull(candidates.deletedAt), isNotNull(candidates.purgeAfter), lte(candidates.purgeAfter, new Date())));
  const caps = capabilities();
  const llm = llmBackend();
  const rows: [string, string][] = [
    ["AI model", llm === "claude" ? "Claude API (Anthropic SDK)" : llm === "gateway" ? "Vercel AI Gateway" : "Not configured: scripted demo"],
    ["Speech to text", caps.serverStt ? "Browser speech recognition, server model as fallback" : "Browser speech recognition only"],
    ["Text to speech", caps.serverTts ? (ttsBackend() === "elevenlabs" ? "ElevenLabs" : "Server model via AI Gateway") : "Browser speech synthesis"],
    ["Avatar", caps.avatar === "hosted" ? "Hosted real-time avatar" : caps.avatarDegraded ? "Local portrait (hosted requested but not fully configured)" : "Local animated portrait"],
  ];
  const overdue = due?.n ?? 0;

  return (
    <PageShell width="narrow">
      <PageHeader
        title="Settings"
        subtitle="Branding shown to candidates, and how long their data is kept."
        action={who.role === "admin" ? <LinkButton href="/dashboard/settings/users" variant="quiet" icon="user">Manage users</LinkButton> : undefined}
      />
      <SetupList {...setupInput(cfg?.privacyContact)} />

      <SettingsForm agencyName={cfg?.agencyName ?? ""} accentColor={cfg?.accentColor ?? DEFAULT_ACCENT} retentionDays={cfg?.retentionDays ?? 30} hasLogo={Boolean(cfg?.logo)} privacyContact={cfg?.privacyContact ?? ""} />

      <IntegrationsForm
        calendars={(Object.keys(CALENDARS) as CalendarProvider[]).map((id) => ({ id, label: CALENDAR_LABELS[id], missing: calendarMissing(id) }))}
        calendarProvider={cfg?.calendarProvider ?? null}
        platforms={MEETING_PROVIDERS.map((id) => ({ id, label: MEETING_LABELS[id], missing: TRANSCRIPT_SOURCES[id].missing() }))}
        enabled={cfg?.transcriptProviders ?? []}
      />

      <Sheet labelledBy="retention">
        <h2 id="retention" className="text-title3">Retention clean-up</h2>
        <p className="text-body mt-2 text-ink-2">
          Expired data is deleted automatically by a background job that runs every minute while the server is up (and by the scheduled maintenance call, if you configured one). Interviews in progress are never deleted.{" "}
          <span className="num">{overdue}</span> candidate record{overdue === 1 ? " is" : "s are"} past the retention period right now.
        </p>
        <form action={runPurge} className="mt-4">
          <Button>Run retention clean-up now</Button>
        </form>
      </Sheet>

      <Sheet labelledBy="providers">
        <Disclosure summary={<span id="providers" className="font-semibold">Providers in use</span>}>
          <div>
            <p className="text-body text-ink-2">Set on the server through environment variables, not here; see the README. Operator information.</p>
            <dl className="ui-divide mt-3 text-body">
              {rows.map(([k, v]) => (
                <div key={k} className="flex flex-wrap justify-between gap-2 py-2"><dt className="text-ink-2">{k}</dt><dd className="font-medium">{v}</dd></div>
              ))}
            </dl>
          </div>
        </Disclosure>
      </Sheet>
    </PageShell>
  );
}
