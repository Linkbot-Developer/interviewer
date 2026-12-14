import { NextResponse, type NextRequest } from "next/server";
import { getRecruiter } from "@/lib/auth";
import { beginConnect, DEFAULT_NEXT, larkRedirectUri, safeNext } from "@/lib/meetings/lark-identity";
import { larkAuthorizeUrl, larkCalendar } from "@/lib/meetings/lark";

/** Starts "Connect Lark": remembers where to come back to, then sends the person to Lark's sign-in page. */
export async function GET(req: NextRequest) {
  const who = await getRecruiter();
  const back = (next: string, flag: string) => {
    const url = new URL(next, req.nextUrl.origin);
    url.searchParams.set("lark", flag);
    return NextResponse.redirect(url);
  };
  if (!who) return NextResponse.redirect(new URL("/login", req.nextUrl.origin));
  const next = safeNext(req.nextUrl.searchParams.get("next"));
  if (larkCalendar.missing().length > 0) return back(next, "unavailable");
  const state = await beginConnect(who.sessionId, next);
  if (!state) return back(next || DEFAULT_NEXT, "failed");
  return NextResponse.redirect(larkAuthorizeUrl(state, larkRedirectUri(req.nextUrl.origin)));
}
