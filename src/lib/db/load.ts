import { eq } from "drizzle-orm";
import type { Db } from "./index";
import { candidates, jobs } from "./schema";

/** The full candidate row with this id, erased or not. */
export async function loadCandidate(db: Db, id: string) {
  const [row] = await db.select().from(candidates).where(eq(candidates.id, id));
  return row;
}

/** The full job row with this id. */
export async function loadJob(db: Db, id: string) {
  const [row] = await db.select().from(jobs).where(eq(jobs.id, id));
  return row;
}
