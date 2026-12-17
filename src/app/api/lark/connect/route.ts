import { NextResponse, type NextRequest } from "next/server";
import { getRecruiter } from "@/lib/auth";
import { beginConnect, larkRedirectUri, safeNext } from "@/lib/meetings/lark-identity";
import { larkAuthorizeUrl, larkCalendar } from "@/lib/meetings/lark";
import { redirectWithLarkFlag } from "../redirect";

/** Starts "Connect Lark": remembers where to come back to, then sends the person to Lark's sign-in page. */
export async function GET(req: NextRequest) {
  const { origin } = req.nextUrl;
  const who = await getRecruiter();
  if (!who) return NextResponse.redirect(new URL("/login", origin));
  const next = safeNext(req.nextUrl.searchParams.get("next"));
  if (larkCalendar.missing().length > 0) return redirectWithLarkFlag(origin, next, "unavailable");
  const state = await beginConnect(who.sessionId, next);
  if (!state) return redirectWithLarkFlag(origin, next, "failed");
  return NextResponse.redirect(larkAuthorizeUrl(state, larkRedirectUri(origin)));
}
