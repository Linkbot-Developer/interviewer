import { agendaEvents, scheduledInterviews } from "@/lib/agenda";
import { feedOwner } from "@/lib/calendar-feed";
import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { icsCalendar } from "@/lib/ics";

/** Serves the recruiter's interview agenda for the next 90 days as an .ics calendar subscription, authorized by the feed token. */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getDb();
  const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
  if (!(await feedOwner(db, token))) return new Response("Not found", { status: 404, headers });
  const base = appUrl() ?? new URL(request.url).origin;
  const body = icsCalendar(agendaEvents(await scheduledInterviews(db, { days: 90 }), base), { name: "Interviews" });
  return new Response(body, { headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8" } });
}
