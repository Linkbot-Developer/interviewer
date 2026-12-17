import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { getRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { logError } from "@/lib/log";
import { larkPersonFromCode } from "@/lib/meetings/lark";
import { DEFAULT_NEXT, finishConnect, larkRedirectUri, setLarkPerson } from "@/lib/meetings/lark-identity";
import { redirectWithLarkFlag } from "../redirect";

/** Lark sends the person back here with a one-time code. */
export async function GET(req: NextRequest) {
  const { origin, searchParams: params } = req.nextUrl;
  const who = await getRecruiter();
  if (!who) return NextResponse.redirect(new URL("/login", origin));
  const next = await finishConnect(who.sessionId, params.get("state"));
  const back = (flag: string) => redirectWithLarkFlag(origin, next ?? DEFAULT_NEXT, flag);
  const code = params.get("code");
  if (!next || !code || params.get("error")) return back("failed");
  try {
    const person = await larkPersonFromCode(code, larkRedirectUri(origin));
    if (!(await setLarkPerson(who.sessionId, { id: person.openId, name: person.name }))) return back("failed");
    await audit(await getDb(), { actor: who.email, action: "calendar_account_connected", detail: `lark: ${person.name}` }).catch((e) => logError("lark.audit", e));
    return back("connected");
  } catch (e) {
    logError("lark.connect", e);
    return back("failed");
  }
}
