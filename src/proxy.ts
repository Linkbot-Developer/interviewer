import { NextResponse, type NextRequest } from "next/server";
import { RECRUITER_COOKIE, verifySessionValue } from "@/lib/session-token";
import { r2UploadOrigin, storeKind } from "@/lib/recording/store-kind";

// Two jobs: a first line of defence for the recruiter area (pages, actions and
// routes also call requireRecruiter() themselves, which checks revocation), and
// a per-request Content-Security-Policy with a nonce for every page.

const PROTECTED = /^\/(dashboard|api\/jobs|api\/candidates|api\/audit|api\/review|api\/lark)(\/|$)/;

function contentSecurityPolicy(nonce: string): string {
  const dev = process.env.NODE_ENV !== "production";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes carry the agency accent colour and meter widths.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    "font-src 'self'",
    // Simli is the optional hosted avatar. Cloudflare R2 only when it stores interview recordings: the candidate's browser
    // uploads each piece straight to it with a link this server signed for that one file, its type and its size.
    `connect-src 'self' https://api.simli.ai wss://api.simli.ai${storeKind() === "r2" && r2UploadOrigin() ? ` ${r2UploadOrigin()}` : ""}${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Only when the site really is on HTTPS: on plain http this makes browsers fetch the
    // stylesheet and scripts over https, which fails and leaves an unstyled, dead page.
    ...((process.env.APP_URL ?? "").trim().startsWith("https://") ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // Server actions check the session themselves and answer with a redirect the
  // client understands; a redirect from here would surface as a crash screen.
  const isAction = request.method === "POST" && request.headers.has("next-action");
  if (!isAction && PROTECTED.test(pathname) && !verifySessionValue(request.cookies.get(RECRUITER_COOKIE)?.value)) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (pathname.startsWith("/api/")) return NextResponse.next();

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
