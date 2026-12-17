import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { adminsRemaining, authenticate, getRecruiter } from "@/lib/auth";
import { openDb } from "@/lib/db";
import { auditLog, sessions, users } from "@/lib/db/schema";
import { RECRUITER_COOKIE } from "@/lib/session-token";
import { changeUserRole, createUser, disableUser, enableUser, listUsers, resetUserPassword } from "@/app/dashboard/users/actions";
import { tempDbFile } from "../helpers/app-db";
import { fd } from "../helpers/form";
import { jar } from "../helpers/next-request";
import { db, ENV_EMAIL, GOOD, seedUser, signInAs, signInEnv, useIdentityDb, userRow } from "./p2-identity-fixture";

useIdentityDb();

const actions = async () => (await db.select().from(auditLog)).map((r) => r.action);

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
    const anaCookie = jar.get(RECRUITER_COOKIE)!;
    await signInEnv();
    expect(await disableUser(null, fd({ userId: id }))).toMatchObject({ ok: true });
    expect(await db.select().from(sessions).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)))).toHaveLength(0);
    jar.set(RECRUITER_COOKIE, anaCookie);
    expect(await getRecruiter()).toBeNull();
    expect(await authenticate("ana@example.com", GOOD)).toBeNull();
    await signInEnv();
    expect(await enableUser(null, fd({ userId: id }))).toMatchObject({ ok: true });
    expect((await authenticate("ana@example.com", GOOD))?.userId).toBe(id);
  });

  it("reset a password, revoke sessions and make the old password fail", async () => {
    const id = await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const anaCookie = jar.get(RECRUITER_COOKIE)!;
    await signInEnv();
    const next = "a brand new passphrase!";
    expect(await resetUserPassword(null, fd({ userId: id, password: "tiny" }))).toMatchObject({ ok: false });
    expect(await resetUserPassword(null, fd({ userId: id, password: next }))).toMatchObject({ ok: true });
    jar.set(RECRUITER_COOKIE, anaCookie);
    expect(await getRecruiter()).toBeNull();
    expect(await authenticate("ana@example.com", GOOD)).toBeNull();
    expect((await authenticate("ana@example.com", next))?.userId).toBe(id);
  });

  it("let an administrator reset their own password and keep their current session", async () => {
    const id = await seedUser("root@example.com", "admin");
    await signInAs("root@example.com");
    const current = jar.get(RECRUITER_COOKIE)!;
    await signInAs("root@example.com");
    const other = jar.get(RECRUITER_COOKIE)!;
    jar.set(RECRUITER_COOKIE, current);
    expect(await resetUserPassword(null, fd({ userId: id, password: "yet another passphrase" }))).toMatchObject({ ok: true });
    expect(await getRecruiter()).not.toBeNull();
    jar.set(RECRUITER_COOKIE, other);
    expect(await getRecruiter()).toBeNull();
  });

  it("change roles, and refuse to change your own", async () => {
    const admin = await seedUser("root@example.com", "admin");
    const other = await seedUser("ana@example.com", "recruiter");
    await signInAs("root@example.com");
    expect(await changeUserRole(null, fd({ userId: other, role: "admin" }))).toMatchObject({ ok: true });
    expect((await userRow(other)).role).toBe("admin");
    expect(await changeUserRole(null, fd({ userId: admin, role: "recruiter" }))).toMatchObject({ ok: false, error: expect.stringMatching(/your own/i) });
    expect(await changeUserRole(null, fd({ userId: other, role: "owner" }))).toMatchObject({ ok: false });
    expect((await userRow(admin)).role).toBe("admin");
  });

  it("refuse to disable yourself", async () => {
    const admin = await seedUser("root@example.com", "admin");
    await signInAs("root@example.com");
    expect(await disableUser(null, fd({ userId: admin }))).toMatchObject({ ok: false, error: expect.stringMatching(/your own/i) });
    expect((await userRow(admin)).disabledAt).toBeNull();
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
    expect(await adminsRemaining(db, a)).toBe(2);
    delete process.env.RECRUITER_EMAIL;
    expect(await adminsRemaining(db, a)).toBe(1);
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, b));
    expect(await adminsRemaining(db, a)).toBe(0);
    expect(await adminsRemaining(db, r)).toBe(1);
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
    const fresh = await openDb(`file:${tempDbFile("identity-fresh")}`);
    await fresh.insert(sessions).values({ id: "s1", email: "x@example.com", createdAt: new Date(), expiresAt: new Date(Date.now() + 1000) });
    const row = (await fresh.select().from(sessions))[0]!;
    expect(row.userId).toBeNull();
    expect(await fresh.select().from(users)).toEqual([]);
  });
});
