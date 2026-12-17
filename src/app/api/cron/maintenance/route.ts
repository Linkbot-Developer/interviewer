import { getDb } from "@/lib/db";
import { runMaintenance } from "@/lib/maintenance";
import { safeEqual } from "@/lib/session-token";

/** Runs scheduled maintenance. Call with "Authorization: Bearer <CRON_SECRET>"; answers 404 while CRON_SECRET is unset. */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret.length < 24) return new Response(null, { status: 404 });
  if (!safeEqual(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) return new Response(null, { status: 401 });
  const result = await runMaintenance(await getDb());
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}

export const GET = POST;

export const maxDuration = 300;
