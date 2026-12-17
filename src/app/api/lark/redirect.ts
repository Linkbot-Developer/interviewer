import { NextResponse } from "next/server";

/** Redirects to `path` on this site with `?lark=<flag>` set. */
export function redirectWithLarkFlag(origin: string, path: string, flag: string): NextResponse {
  const url = new URL(path, origin);
  url.searchParams.set("lark", flag);
  return NextResponse.redirect(url);
}
