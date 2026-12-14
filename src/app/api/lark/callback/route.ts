import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { getRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { logError } from "@/lib/log";
import { larkPersonFromCode } from "@/lib/meetings/lark";
import { DEFAULT_NEXT, finishConnect, larkRedirectUri, setLarkPerson } from "@/lib/meetings/lark-identity";

/** Lark sends the person back here with a one-time code. Nothing from the code or the answers is logged. */
export async function GET(req: NextRequest) {
  const who = await getRecruiter();
  if (!who) return NextResponse.redirect(new URL("/login", req.nextUrl.origin));
  const params = req.nextUrl.searchParams;
  const next = await finishConnect(who.sessionId, params.get("state"));
  const back = (flag: string) => {
    const url = new URL(next ?? DEFAULT_NEXT, req.nextUrl.origin);
    url.searchParams.set("lark", flag);
    return NextResponse.redirect(url);
  };
  const code = params.get("code");
  if (!next || !code || params.get("error")) return back("failed");
  try {
    const person = await larkPersonFromCode(code, larkRedirectUri(req.nextUrl.origin));
    if (!(await setLarkPerson(who.sessionId, { id: person.openId, name: person.name }))) return back("failed");
    // The login can be shared, so the audit trail names the person who connected.
    await audit(await getDb(), { actor: who.email, action: "calendar_account_connected", detail: `lark: ${person.name}` }).catch((e) => logError("lark.audit", e));
    return back("connected");
  } catch (e) {
    logError("lark.connect", e);
    return back("failed");
  }
}
