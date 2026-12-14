import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Count every scrypt call so a test can prove a login always costs one derivation.
const scryptCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const wrapped = ((...args: Parameters<typeof actual.scrypt>) => {
    scryptCalls.n += 1;
    return (actual.scrypt as (...a: unknown[]) => unknown)(...args);
  }) as typeof actual.scrypt;
  return { ...actual, scrypt: wrapped, default: { ...actual, scrypt: wrapped } };
});

// A cookie jar and a redirect that throws, standing in for the Next request scope.
const jar = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.map.has(name) ? { name, value: jar.map.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.map.set(name, value),
    delete: (name: string) => void jar.map.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { adminsRemaining, authenticate, endSession, getRecruiter, hashPassword, passwordProblem, startSession, verifyLogin } from "@/lib/auth";
import { getDb, openDb, type Db } from "@/lib/db";
import { auditLog, sessions, users } from "@/lib/db/schema";
import { createSessionValue, RECRUITER_COOKIE, verifySessionValue } from "@/lib/session-token";
import { changeUserRole, createUser, disableUser, enableUser, listUsers, resetUserPassword } from "@/app/dashboard/users/actions";

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
const GOOD = "correct horse battery staple";
const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

let db: Db;
let envHash = "";
const setEnv = () => {
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = envHash;
  process.env.SESSION_SECRET = "x".repeat(40);
};

beforeAll(async () => {
  envHash = saltHash(ENV_PASSWORD);
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-identity-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
});

beforeEach(async () => {
  setEnv();
  jar.map.clear();
  await db.delete(sessions);
  await db.delete(users);
  await db.delete(auditLog);
});

afterEach(() => {
  scryptCalls.n = 0;
});

const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

async function signInEnv() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  expect(who).not.toBeNull();
  await startSession(who!.email, who!.userId);
}

async function seedUser(email: string, role: "admin" | "recruiter" = "recruiter", password = GOOD, name = "Person") {
  const id = `u_${email}`;
  await db.insert(users).values({ id, email, name, passwordHash: saltHash(password), role, createdAt: new Date(), createdBy: ENV_EMAIL, passwordChangedAt: new Date() });
  return id;
}

async function signInAs(email: string, password = GOOD) {
  jar.map.clear();
  const who = await authenticate(email, password);
  expect(who).not.toBeNull();
  await startSession(who!.email, who!.userId);
  return who!;
}

const actions = async () => (await db.select().from(auditLog)).map((r) => r.action);

describe("login", () => {
  it("keeps the environment login working as the bootstrap administrator", async () => {
    expect(await verifyLogin(` ${ENV_EMAIL.toUpperCase()} `, ENV_PASSWORD)).toBe(true);
    expect(await authenticate(ENV_EMAIL, ENV_PASSWORD)).toEqual({ email: ENV_EMAIL, role: "admin", userId: null, name: null });
    expect(await verifyLogin(ENV_EMAIL, "wrong password")).toBe(false);
  });

  it("lets a user sign in with their own password, and not with the bootstrap password", async () => {
    await seedUser("ana@example.com", "recruiter", GOOD, "Ana Lim");
    expect(await authenticate("Ana@Example.com", GOOD)).toEqual({ email: "ana@example.com", role: "recruiter", userId: "u_ana@example.com", name: "Ana Lim" });
    expect(await authenticate("ana@example.com", ENV_PASSWORD)).toBeNull();
    expect(await authenticate("ana@example.com", "wrong wrong wrong")).toBeNull();
  });

  it("runs exactly one scrypt for a wrong password, an unknown email, a disabled user and a success", async () => {
    await seedUser("ana@example.com");
    const gone = await seedUser("gone@example.com");
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, gone));
    const cases: Array<[string, string, boolean]> = [
      ["ana@example.com", GOOD, true],
      ["ana@example.com", "not the password", false],
      ["nobody@example.com", "whatever password", false],
      ["gone@example.com", GOOD, false],
      [ENV_EMAIL, ENV_PASSWORD, true],
      [ENV_EMAIL, "not the password", false],
    ];
    for (const [email, pw, ok] of cases) {
      scryptCalls.n = 0;
      expect(!!(await authenticate(email, pw)), `${email}`).toBe(ok);
      expect(scryptCalls.n, `${email} scrypt calls`).toBe(1);
    }
  });

  it("still runs one scrypt when no environment login is configured", async () => {
    delete process.env.RECRUITER_EMAIL;
    delete process.env.RECRUITER_PASSWORD_HASH;
    scryptCalls.n = 0;
    expect(await authenticate("nobody@example.com", "whatever password")).toBeNull();
    expect(scryptCalls.n).toBe(1);
  });

  it("refuses a disabled user even with the right password", async () => {
    const id = await seedUser("ana@example.com");
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, id));
    expect(await authenticate("ana@example.com", GOOD)).toBeNull();
  });

  it("lets a user row with the bootstrap email take precedence over the environment password", async () => {
    await seedUser(ENV_EMAIL, "recruiter", GOOD);
    expect(await authenticate(ENV_EMAIL, ENV_PASSWORD)).toBeNull();
    expect((await authenticate(ENV_EMAIL, GOOD))?.userId).toBe(`u_${ENV_EMAIL}`);
  });
});

describe("sessions", () => {
  it("carry the person: email, role, name and user id", async () => {
    const id = await seedUser("ana@example.com", "recruiter", GOOD, "Ana Lim");
    await signInAs("ana@example.com");
    expect(await getRecruiter()).toMatchObject({ email: "ana@example.com", role: "recruiter", userId: id, name: "Ana Lim" });
  });

  it("give the bootstrap administrator role admin and no user id", async () => {
    await signInEnv();
    const who = await getRecruiter();
    expect(who).toMatchObject({ email: ENV_EMAIL, role: "admin" });
    expect(who?.userId).toBeUndefined();
  });

  it("read the role from the database on every request", async () => {
    const id = await seedUser("ana@example.com", "admin");
    await signInAs("ana@example.com");
    expect((await getRecruiter())?.role).toBe("admin");
    await db.update(users).set({ role: "recruiter" }).where(eq(users.id, id));
    expect((await getRecruiter())?.role).toBe("recruiter");
  });

  it("stop working when the user is disabled, even before the sessions are revoked", async () => {
    const id = await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, id));
    expect(await getRecruiter()).toBeNull();
  });

  it("are not usable when the cookie names a user the session row does not belong to", async () => {
    await seedUser("ana@example.com");
    const bob = await seedUser("bob@example.com");
    await signInAs("ana@example.com");
    const sid = verifySessionValue(jar.map.get(RECRUITER_COOKIE))!.sessionId;
    // A validly signed cookie that claims Bob, pointing at Ana's session row.
    jar.map.set(RECRUITER_COOKIE, createSessionValue("bob@example.com", sid, Date.now(), bob)!);
    expect(await getRecruiter()).toBeNull();
  });

  it("are signed, so a user cookie cannot be forged without the secret", async () => {
    const id = await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const value = jar.map.get(RECRUITER_COOKIE)!;
    expect(verifySessionValue(value)).toMatchObject({ email: "ana@example.com", userId: id });
    const [body] = value.split(".");
    expect(verifySessionValue(`${body}.AAAA`)).toBeNull();
  });

  it("survive a change of the environment password for users, but not for the bootstrap administrator", async () => {
    await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const userCookie = jar.map.get(RECRUITER_COOKIE)!;
    await signInEnv();
    const envCookie = jar.map.get(RECRUITER_COOKIE)!;
    process.env.RECRUITER_PASSWORD_HASH = saltHash("another bootstrap password");
    expect(verifySessionValue(userCookie)).not.toBeNull();
    expect(verifySessionValue(envCookie)).toBeNull();
  });

  it("end on sign-out", async () => {
    await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const cookie = jar.map.get(RECRUITER_COOKIE)!;
    await endSession();
    jar.map.set(RECRUITER_COOKIE, cookie);
    expect(await getRecruiter()).toBeNull();
  });
});

describe("password rules", () => {
  it("states a minimum of 12 characters and rejects weak choices", () => {
    expect(passwordProblem("short1!", { email: "a@b.com", name: "A" })).toMatch(/at least 12/);
    expect(passwordProblem("aaaaaaaaaaaaaaaa", { email: "a@b.com", name: "A" })).toMatch(/different/i);
    expect(passwordProblem("password1234", { email: "a@b.com", name: "A" })).toMatch(/common/i);
    expect(passwordProblem("annalim-is-here", { email: "annalim@example.com", name: "Anna" })).toMatch(/email/i);
    expect(passwordProblem("x".repeat(300) + "y", { email: "a@b.com", name: "A" })).toMatch(/at most/);
    expect(passwordProblem(GOOD, { email: "a@b.com", name: "A" })).toBeNull();
  });

  it("hashes in the same salt:hash format as the environment value", async () => {
    const h = await hashPassword(GOOD);
    expect(h).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await hashPassword(GOOD)).not.toBe(h);
  });
});

describe("user management actions", () => {
  it("refuse anyone who is not an administrator", async () => {
    await seedUser("ana@example.com", "recruiter");
    const target = await seedUser("bob@example.com", "recruiter");
    await signInAs("ana@example.com");
    const denied = { ok: false, error: expect.stringMatching(/administrator/i) };
    expect(await createUser(null, fd({ email: "c@example.com", name: "C", password: GOOD, role: "recruiter" }))).toMatchObject(denied);
    expect(await disableUser(null, fd({ userId: target }))).toMatchObject(denied);
    expect(await enableUser(null, fd({ userId: target }))).toMatchObject(denied);
    expect(await resetUserPassword(null, fd({ userId: target, password: GOOD + "!" }))).toMatchObject(denied);
    expect(await changeUserRole(null, fd({ userId: target, role: "admin" }))).toMatchObject(denied);
    await expect(listUsers()).rejects.toThrow(/forbidden/i);
    expect((await db.select().from(users)).map((u) => u.email).sort()).toEqual(["ana@example.com", "bob@example.com"]);
    expect(await actions()).toEqual([]);
  });

  it("send a signed-out caller to the login page", async () => {
    await expect(createUser(null, fd({ email: "c@example.com", name: "C", password: GOOD, role: "recruiter" }))).rejects.toThrow("REDIRECT:/login");
    await expect(listUsers()).rejects.toThrow("REDIRECT:/login");
  });

  it("let the bootstrap administrator create a user, who can then sign in", async () => {
    await signInEnv();
    const res = await createUser(null, fd({ email: " New.Person@Example.com ", name: "  New Person ", password: GOOD, role: "recruiter" }));
    expect(res).toMatchObject({ ok: true });
    const row = (await db.select().from(users))[0]!;
    expect(row).toMatchObject({ email: "new.person@example.com", name: "New Person", role: "recruiter", createdBy: ENV_EMAIL, disabledAt: null });
    expect(row.passwordHash).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    expect(row.passwordHash).not.toContain(GOOD);
    expect((await authenticate("new.person@example.com", GOOD))?.userId).toBe(row.id);
  });

  it("reject weak passwords, bad emails, duplicates, the bootstrap email and unknown roles", async () => {
    await signInEnv();
    const base = { email: "c@example.com", name: "C", password: GOOD, role: "recruiter" };
    expect(await createUser(null, fd({ ...base, password: "short" }))).toMatchObject({ ok: false, error: expect.stringMatching(/at least 12/) });
    expect(await createUser(null, fd({ ...base, email: "not-an-email" }))).toMatchObject({ ok: false });
    expect(await createUser(null, fd({ ...base, name: "  " }))).toMatchObject({ ok: false });
    expect(await createUser(null, fd({ ...base, role: "owner" }))).toMatchObject({ ok: false });
    expect(await createUser(null, fd({ ...base, email: ENV_EMAIL.toUpperCase() }))).toMatchObject({ ok: false, error: expect.stringMatching(/bootstrap/i) });
    expect(await createUser(null, fd(base))).toMatchObject({ ok: true });
    expect(await createUser(null, fd({ ...base, email: "C@Example.com" }))).toMatchObject({ ok: false, error: expect.stringMatching(/already/i) });
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("disable a user and revoke their open sessions; enable lets them back in", async () => {
    const id = await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const anaCookie = jar.map.get(RECRUITER_COOKIE)!;
    await signInEnv();
    expect(await disableUser(null, fd({ userId: id }))).toMatchObject({ ok: true });
    expect(await db.select().from(sessions).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)))).toHaveLength(0);
    jar.map.set(RECRUITER_COOKIE, anaCookie);
    expect(await getRecruiter()).toBeNull();
    expect(await authenticate("ana@example.com", GOOD)).toBeNull();
    await signInEnv();
    expect(await enableUser(null, fd({ userId: id }))).toMatchObject({ ok: true });
    expect((await authenticate("ana@example.com", GOOD))?.userId).toBe(id);
  });

  it("reset a password, revoke sessions and make the old password fail", async () => {
    const id = await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const anaCookie = jar.map.get(RECRUITER_COOKIE)!;
    await signInEnv();
    const next = "a brand new passphrase!";
    expect(await resetUserPassword(null, fd({ userId: id, password: "tiny" }))).toMatchObject({ ok: false });
    expect(await resetUserPassword(null, fd({ userId: id, password: next }))).toMatchObject({ ok: true });
    jar.map.set(RECRUITER_COOKIE, anaCookie);
    expect(await getRecruiter()).toBeNull();
    expect(await authenticate("ana@example.com", GOOD)).toBeNull();
    expect((await authenticate("ana@example.com", next))?.userId).toBe(id);
  });

  it("let an administrator reset their own password and keep their current session", async () => {
    const id = await seedUser("root@example.com", "admin");
    await signInAs("root@example.com");
    const current = jar.map.get(RECRUITER_COOKIE)!;
    await signInAs("root@example.com");
    const other = jar.map.get(RECRUITER_COOKIE)!;
    jar.map.set(RECRUITER_COOKIE, current);
    expect(await resetUserPassword(null, fd({ userId: id, password: "yet another passphrase" }))).toMatchObject({ ok: true });
    expect(await getRecruiter()).not.toBeNull(); // the session that made the change survives
    jar.map.set(RECRUITER_COOKIE, other);
    expect(await getRecruiter()).toBeNull();
  });

  it("change roles, and refuse to change your own", async () => {
    const admin = await seedUser("root@example.com", "admin");
    const other = await seedUser("ana@example.com", "recruiter");
    await signInAs("root@example.com");
    expect(await changeUserRole(null, fd({ userId: other, role: "admin" }))).toMatchObject({ ok: true });
    expect((await db.select().from(users).where(eq(users.id, other)))[0]!.role).toBe("admin");
    expect(await changeUserRole(null, fd({ userId: admin, role: "recruiter" }))).toMatchObject({ ok: false, error: expect.stringMatching(/your own/i) });
    expect(await changeUserRole(null, fd({ userId: other, role: "owner" }))).toMatchObject({ ok: false });
    expect((await db.select().from(users).where(eq(users.id, admin)))[0]!.role).toBe("admin");
  });

  it("refuse to disable yourself", async () => {
    const admin = await seedUser("root@example.com", "admin");
    await signInAs("root@example.com");
    expect(await disableUser(null, fd({ userId: admin }))).toMatchObject({ ok: false, error: expect.stringMatching(/your own/i) });
    expect((await db.select().from(users).where(eq(users.id, admin)))[0]!.disabledAt).toBeNull();
  });

  it("answer a missing user with an error, not a crash", async () => {
    await signInEnv();
    expect(await disableUser(null, fd({ userId: "nope" }))).toMatchObject({ ok: false, error: expect.stringMatching(/not found/i) });
    expect(await changeUserRole(null, fd({ userId: "nope", role: "admin" }))).toMatchObject({ ok: false });
    expect(await resetUserPassword(null, fd({ userId: "nope", password: GOOD }))).toMatchObject({ ok: false });
  });

  it("list users without password material, and name the bootstrap administrator", async () => {
    await seedUser("ana@example.com");
    await signInEnv();
    const res = await listUsers();
    expect(res.bootstrapAdmin).toBe(ENV_EMAIL);
    expect(res.users).toHaveLength(1);
    expect(Object.keys(res.users[0]!).sort()).toEqual(["createdAt", "createdBy", "disabledAt", "email", "id", "name", "passwordChangedAt", "role"]);
    expect(JSON.stringify(res)).not.toMatch(/[0-9a-f]{64}/);
  });
});

describe("last administrator guard", () => {
  it("counts enabled admins, and the bootstrap administrator only when the environment login is configured", async () => {
    const a = await seedUser("a@example.com", "admin");
    const b = await seedUser("b@example.com", "admin");
    const r = await seedUser("r@example.com", "recruiter");
    expect(await adminsRemaining(db, a)).toBe(2); // b + bootstrap
    delete process.env.RECRUITER_EMAIL;
    expect(await adminsRemaining(db, a)).toBe(1); // b only
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, b));
    expect(await adminsRemaining(db, a)).toBe(0);
    expect(await adminsRemaining(db, r)).toBe(1); // a is still there
  });

  it("lets an administrator remove another administrator only while one stays", async () => {
    const a = await seedUser("a@example.com", "admin");
    const b = await seedUser("b@example.com", "admin");
    await signInAs("a@example.com");
    expect(await changeUserRole(null, fd({ userId: b, role: "recruiter" }))).toMatchObject({ ok: true });
    expect(await disableUser(null, fd({ userId: a }))).toMatchObject({ ok: false });
  });
});

describe("audit", () => {
  it("records each change with the acting administrator and no password material", async () => {
    await signInEnv();
    await createUser(null, fd({ email: "ana@example.com", name: "Ana", password: GOOD, role: "recruiter" }));
    const id = (await db.select().from(users))[0]!.id;
    await resetUserPassword(null, fd({ userId: id, password: "the second passphrase" }));
    await changeUserRole(null, fd({ userId: id, role: "admin" }));
    await disableUser(null, fd({ userId: id }));
    await enableUser(null, fd({ userId: id }));
    const rows = await db.select().from(auditLog);
    expect(rows.map((r) => r.action)).toEqual(["user_created", "user_password_reset", "user_role_changed", "user_disabled", "user_enabled"]);
    for (const r of rows) {
      expect(r.actor).toBe(ENV_EMAIL);
      const text = `${r.actor} ${r.detail ?? ""}`;
      expect(text).not.toContain(GOOD);
      expect(text).not.toContain("second passphrase");
      expect(text).not.toMatch(/[0-9a-f]{32,}/);
      expect(r.detail).toContain("ana@example.com");
    }
  });

  it("writes nothing for a refused action", async () => {
    await signInEnv();
    await createUser(null, fd({ email: "ana@example.com", name: "Ana", password: "short", role: "recruiter" }));
    expect(await actions()).toEqual([]);
  });
});

describe("migration", () => {
  it("applies on a fresh database and leaves session rows without a user id readable", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "interviewer-identity-fresh-"));
    const fresh = await openDb(`file:${path.join(dir, "fresh.db")}`);
    await fresh.insert(sessions).values({ id: "s1", email: "x@example.com", createdAt: new Date(), expiresAt: new Date(Date.now() + 1000) });
    const row = (await fresh.select().from(sessions))[0]!;
    expect(row.userId).toBeNull();
    expect(await fresh.select().from(users)).toEqual([]);
  });
});
