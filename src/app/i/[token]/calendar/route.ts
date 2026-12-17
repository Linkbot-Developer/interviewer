import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { icsFile } from "@/lib/ics";
import { interviewEventForToken } from "@/lib/interview-event";

/** The interview as an .ics file, for Apple Calendar, Outlook and any other calendar app. Only the link's holder gets it. */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const event = await interviewEventForToken(await getDb(), token, appUrl() ?? new URL(request.url).origin);
  const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
  if (!event) return new Response("Not found", { status: 404, headers });
  return new Response(icsFile(event), {
    headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="interview.ics"' },
  });
}
