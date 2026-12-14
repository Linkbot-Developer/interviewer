import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { triggerMaintenance } from "@/lib/maintenance-trigger";

/** Liveness and readiness: answers 200 only when the database can be queried. Reveals no configuration. */
export async function GET() {
  try {
    const db = await getDb();
    await db.run(sql`select 1`);
    triggerMaintenance("candidate");
    return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
