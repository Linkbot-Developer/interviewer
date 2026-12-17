import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { googleCalendarUrl, icsFile } from "@/lib/ics";
import { interviewEventForToken } from "@/lib/interview-event";

/**
 * The interview as an .ics file, for Apple Calendar, Outlook and any other calendar app; with `to=google`, a redirect to
 * Google Calendar's filled-in event. `at` (UTC ms) asks for a reminder at the candidate's own time when the interview
 * has none. Only the link's holder gets anything.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const url = new URL(request.url);
  const at = Number(url.searchParams.get("at"));
  const event = await interviewEventForToken(await getDb(), token, appUrl() ?? url.origin, { reminderAt: Number.isFinite(at) && at > 0 ? at : undefined });
  const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
  if (!event) return new Response("Not found", { status: 404, headers });
  if (url.searchParams.get("to") === "google") return new Response(null, { status: 303, headers: { ...headers, Location: googleCalendarUrl(event) } });
  return new Response(icsFile(event), {
    headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="interview.ics"' },
  });
}
