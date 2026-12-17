import { openDb, type Db } from "@/lib/db";

/** Opens an in-memory database and makes it the one the routes' getDb() returns. */
export async function openRouteDb() {
  const db = await openDb(":memory:");
  (globalThis as unknown as { __interviewerDb?: Promise<Db> }).__interviewerDb = Promise.resolve(db);
  return db;
}

/** Posts one sentence to /api/tts as the candidate whose session cookie is in the jar. */
export async function postTts(body: { text: string; seq: number; n: number; sig?: string | null }) {
  const { POST } = await import("@/app/api/tts/route");
  return POST(new Request("http://localhost/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
}
