import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

const scryptCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const wrapped = ((...args: Parameters<typeof actual.scrypt>) => {
    scryptCalls.n += 1;
    return (actual.scrypt as (...a: unknown[]) => unknown)(...args);
  }) as typeof actual.scrypt;
  return { ...actual, scrypt: wrapped, default: { ...actual, scrypt: wrapped } };
});
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { authenticate, endSession, getRecruiter, hashPassword, passwordProblem, verifyLogin } from "@/lib/auth";
import { users } from "@/lib/db/schema";
import { createSessionValue, RECRUITER_COOKIE, verifySessionValue } from "@/lib/session-token";
import { jar } from "../helpers/next-request";
import { saltHash } from "../helpers/password";
import { db, ENV_EMAIL, ENV_PASSWORD, GOOD, seedUser, signInAs, signInEnv, useIdentityDb } from "./p2-identity-fixture";

useIdentityDb();

afterEach(() => {
  scryptCalls.n = 0;
});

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
    const sid = verifySessionValue(jar.get(RECRUITER_COOKIE))!.sessionId;
    jar.set(RECRUITER_COOKIE, createSessionValue("bob@example.com", sid, Date.now(), bob)!);
    expect(await getRecruiter()).toBeNull();
  });

  it("are signed, so a user cookie cannot be forged without the secret", async () => {
    const id = await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const value = jar.get(RECRUITER_COOKIE)!;
    expect(verifySessionValue(value)).toMatchObject({ email: "ana@example.com", userId: id });
    const [body] = value.split(".");
    expect(verifySessionValue(`${body}.AAAA`)).toBeNull();
  });

  it("survive a change of the environment password for users, but not for the bootstrap administrator", async () => {
    await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const userCookie = jar.get(RECRUITER_COOKIE)!;
    await signInEnv();
    const envCookie = jar.get(RECRUITER_COOKIE)!;
    process.env.RECRUITER_PASSWORD_HASH = saltHash("another bootstrap password");
    expect(verifySessionValue(userCookie)).not.toBeNull();
    expect(verifySessionValue(envCookie)).toBeNull();
  });

  it("end on sign-out", async () => {
    await seedUser("ana@example.com");
    await signInAs("ana@example.com");
    const cookie = jar.get(RECRUITER_COOKIE)!;
    await endSession();
    jar.set(RECRUITER_COOKIE, cookie);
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
