import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import { runMaintenance } from "@/lib/maintenance";

/**
 * Scheduled maintenance for hosts without a long-running process.
 * Call with "Authorization: Bearer <CRON_SECRET>". Disabled when CRON_SECRET is unset.
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret.length < 24) return new Response(null, { status: 404 });
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return new Response(null, { status: 401 });
  const result = await runMaintenance(await getDb());
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}

export const GET = POST;

// Its own setting also gives this route its own function on Vercel: it ships ffmpeg (for recording), and without this it
// was grouped with every other API route, which then all carried the 45 MB binary. 300 s stays inside the 5-minute lease.
export const maxDuration = 300;
