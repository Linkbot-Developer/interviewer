"use server";

import { asc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { idField } from "@/app/dashboard/id-field";
import { audit, type AuditAction } from "@/lib/audit";
import { adminsRemaining, hashPassword, passwordProblem, requireRecruiter, revokeUserSessions, type Recruiter } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { USER_ROLES, users, type UserRole } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { logError } from "@/lib/log";

export type UserActionResult = { ok: true; message: string } | { ok: false; error: string };
type UserSummary = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: Date;
  createdBy: string;
  disabledAt: Date | null;
  passwordChangedAt: Date;
};

const FORBIDDEN = "Only administrators can manage users.";
const NOT_FOUND = "User not found.";
const LAST_ADMIN = "This is the last enabled administrator. Add another administrator first.";
const refuse = (error: string): UserActionResult => ({ ok: false, error });
const done = (message: string): UserActionResult => ({ ok: true, message });

const record = (db: Db, actor: string, action: Extract<AuditAction, `user_${string}`>, detail: string) => audit(db, { actor, action, detail });

async function admin(): Promise<Recruiter | null> {
  const who = await requireRecruiter();
  return who.role === "admin" ? who : null;
}

/** Checks the caller is an administrator before reading the form's userId. */
async function authorizeUserChange(formData: FormData): Promise<{ ok: true; who: Recruiter; userId: string } | { ok: false; error: string }> {
  const who = await admin();
  if (!who) return { ok: false, error: FORBIDDEN };
  const id = idField.safeParse(formData.get("userId"));
  if (!id.success) return { ok: false, error: NOT_FOUND };
  return { ok: true, who, userId: id.data };
}

const bootstrapEmail = () => process.env.RECRUITER_EMAIL?.trim().toLowerCase() || null;
const isSelf = (who: Recruiter, target: { id: string; email: string }) => who.userId === target.id || who.email === target.email;
const roleName = (role: UserRole) => (role === "admin" ? "an administrator" : "a recruiter");

const createInput = z.object({
  email: z.string().trim().toLowerCase().max(320).pipe(z.email("Enter a valid email address.")),
  name: z.string().trim().min(1, "Enter the person's name.").max(120),
  password: z.string(),
  role: z.enum(USER_ROLES, "Pick a role: administrator or recruiter."),
});

const isUniqueViolation = (e: unknown): boolean => {
  const cause = (e as { cause?: { code?: unknown } } | null)?.cause;
  return /UNIQUE/i.test(String(cause?.code ?? "")) || /UNIQUE constraint/i.test(e instanceof Error ? e.message : "");
};

export async function listUsers(): Promise<{ users: UserSummary[]; bootstrapAdmin: string | null }> {
  if (!(await admin())) throw new Error("Forbidden");
  const db = await getDb();
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      createdAt: users.createdAt,
      createdBy: users.createdBy,
      disabledAt: users.disabledAt,
      passwordChangedAt: users.passwordChangedAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt), asc(users.email));
  return { users: rows, bootstrapAdmin: bootstrapEmail() };
}

/** formData: email, name, password, role ("admin" | "recruiter"). */
export async function createUser(_prev: UserActionResult | null, formData: FormData): Promise<UserActionResult> {
  const who = await admin();
  if (!who) return refuse(FORBIDDEN);
  const parsed = createInput.safeParse({
    email: formData.get("email") ?? "",
    name: formData.get("name") ?? "",
    password: String(formData.get("password") ?? ""),
    role: formData.get("role") ?? "",
  });
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "Check the form and try again.");
  const { email, name, password, role } = parsed.data;
  if (email === bootstrapEmail()) return refuse("That email is the bootstrap administrator's login and cannot also be a user.");
  const problem = passwordProblem(password, { email, name });
  if (problem) return refuse(problem);

  const db = await getDb();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) return refuse("A user with that email already exists.");
  const now = new Date();
  try {
    await db.insert(users).values({ id: newId(), email, name, passwordHash: await hashPassword(password), role, createdAt: now, createdBy: who.email, passwordChangedAt: now });
  } catch (e) {
    if (isUniqueViolation(e)) return refuse("A user with that email already exists.");
    logError("users.create", e);
    return refuse("Could not create the user. Try again.");
  }
  await record(db, who.email, "user_created", `${email} (${role})`);
  revalidatePath("/dashboard", "layout");
  return done(`Created ${email}.`);
}

/** formData: userId. Ends the person's open sessions. */
export async function disableUser(_prev: UserActionResult | null, formData: FormData): Promise<UserActionResult> {
  const auth = await authorizeUserChange(formData);
  if (!auth.ok) return auth;
  const { who, userId } = auth;
  const db = await getDb();
  const outcome = await db.transaction(async (tx): Promise<UserActionResult & { email?: string }> => {
    const [target] = await tx.select().from(users).where(eq(users.id, userId));
    if (!target) return refuse(NOT_FOUND);
    if (isSelf(who, target)) return refuse("You cannot disable your own account.");
    if (target.disabledAt) return done(`${target.email} is already disabled.`);
    if (target.role === "admin" && (await adminsRemaining(tx, target.id)) < 1) return refuse(LAST_ADMIN);
    await tx.update(users).set({ disabledAt: new Date() }).where(eq(users.id, target.id));
    await revokeUserSessions(tx, target.id);
    return { ...done(`Disabled ${target.email}.`), email: target.email };
  });
  if (outcome.ok && outcome.email) {
    await record(db, who.email, "user_disabled", outcome.email);
    revalidatePath("/dashboard", "layout");
  }
  return outcome.ok ? done(outcome.message) : outcome;
}

/** formData: userId. Sessions that were ended stay ended. */
export async function enableUser(_prev: UserActionResult | null, formData: FormData): Promise<UserActionResult> {
  const auth = await authorizeUserChange(formData);
  if (!auth.ok) return auth;
  const { who, userId } = auth;
  const db = await getDb();
  const [target] = await db.select().from(users).where(eq(users.id, userId));
  if (!target) return refuse(NOT_FOUND);
  if (!target.disabledAt) return done(`${target.email} is already enabled.`);
  await db.update(users).set({ disabledAt: null }).where(eq(users.id, target.id));
  await record(db, who.email, "user_enabled", target.email);
  revalidatePath("/dashboard", "layout");
  return done(`Enabled ${target.email}.`);
}

/**
 * formData: userId, password. Sets a new password and ends the person's open sessions
 * (for your own account, every session except the one making the change).
 */
export async function resetUserPassword(_prev: UserActionResult | null, formData: FormData): Promise<UserActionResult> {
  const auth = await authorizeUserChange(formData);
  if (!auth.ok) return auth;
  const { who, userId } = auth;
  const password = String(formData.get("password") ?? "");
  const db = await getDb();
  const [target] = await db.select().from(users).where(eq(users.id, userId));
  if (!target) return refuse(NOT_FOUND);
  const problem = passwordProblem(password, { email: target.email, name: target.name });
  if (problem) return refuse(problem);
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash, passwordChangedAt: new Date() }).where(eq(users.id, target.id));
    await revokeUserSessions(tx, target.id, isSelf(who, target) ? who.sessionId : undefined);
  });
  await record(db, who.email, "user_password_reset", target.email);
  revalidatePath("/dashboard", "layout");
  return done(`Password reset for ${target.email}. Their open sessions were ended.`);
}

/** formData: userId, role. You cannot change your own role. */
export async function changeUserRole(_prev: UserActionResult | null, formData: FormData): Promise<UserActionResult> {
  const auth = await authorizeUserChange(formData);
  if (!auth.ok) return auth;
  const { who, userId } = auth;
  const role = z.enum(USER_ROLES).safeParse(formData.get("role"));
  if (!role.success) return refuse("Pick a role: administrator or recruiter.");
  const db = await getDb();
  const outcome = await db.transaction(async (tx): Promise<UserActionResult & { change?: string }> => {
    const [target] = await tx.select().from(users).where(eq(users.id, userId));
    if (!target) return refuse(NOT_FOUND);
    if (isSelf(who, target)) return refuse("You cannot change your own role.");
    if (target.role === role.data) return done(`${target.email} is already ${roleName(role.data)}.`);
    if (target.role === "admin" && (await adminsRemaining(tx, target.id)) < 1) return refuse(LAST_ADMIN);
    await tx.update(users).set({ role: role.data }).where(eq(users.id, target.id));
    return { ...done(`${target.email} is now ${roleName(role.data)}.`), change: `${target.email}: ${target.role} -> ${role.data}` };
  });
  if (outcome.ok && outcome.change) {
    await record(db, who.email, "user_role_changed", outcome.change);
    revalidatePath("/dashboard", "layout");
  }
  return outcome.ok ? done(outcome.message) : outcome;
}
