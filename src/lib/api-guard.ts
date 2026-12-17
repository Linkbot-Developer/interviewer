import { getRecruiter, type Recruiter } from "./auth";

/** The signed-in person for an API route, or the 401 (403 for a non-admin when `admin` is set) JSON response to return. */
export async function recruiterOr401(opts: { admin?: boolean; noStore?: boolean } = {}): Promise<Recruiter | Response> {
  const headers = opts.noStore ? { "Cache-Control": "no-store" } : undefined;
  const who = await getRecruiter();
  if (!who) return Response.json({ error: "Not signed in" }, { status: 401, headers });
  if (opts.admin && who.role !== "admin") return Response.json({ error: "Administrators only" }, { status: 403, headers });
  return who;
}
