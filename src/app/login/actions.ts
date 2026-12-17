"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { authenticate, endSession, knownDevice, rememberDevice, startSession } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { SESSION_SECRET_MIN, capabilities, sessionSecretOk } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { TOO_MANY_ATTEMPTS, withinLimit } from "@/lib/rate-limit";

type Db = Awaited<ReturnType<typeof getDb>>;

const WINDOW_MS = 10 * 60 * 1000;

export async function login(_prev: { error: string } | null, formData: FormData): Promise<{ error: string }> {
  if (!capabilities().authConfigured) {
    return {
      error: sessionSecretOk()
        ? "Login is not configured. Set RECRUITER_EMAIL, RECRUITER_PASSWORD_HASH and SESSION_SECRET."
        : `Login is not configured. SESSION_SECRET must be at least ${SESSION_SECRET_MIN} characters.`,
    };
  }
  const db = await getDb();
  const ip = clientIp(await headers());
  const device = await knownDevice();
  const allowed = device ? await withinLimit(db, `login:device:${device}`, 10, WINDOW_MS) : await withinSharedLimits(db, ip);
  if (!allowed) return { error: TOO_MANY_ATTEMPTS };
  return finishLogin(db, formData);
}

/** Checks the per-address, overall and hourly login limits. Each check records an attempt. */
async function withinSharedLimits(db: Db, ip: string): Promise<boolean> {
  const direct = ip === "direct";
  const perClient = direct || (await withinLimit(db, `login:ip:${ip}`, 8, WINDOW_MS));
  const overall = await withinLimit(db, "login:all", direct ? 30 : 300, WINDOW_MS);
  const hourly = await withinLimit(db, "login:all:hour", direct ? 90 : 900, 6 * WINDOW_MS);
  return perClient && overall && hourly;
}

async function finishLogin(db: Db, formData: FormData): Promise<{ error: string }> {
  const email = String(formData.get("email") ?? "").slice(0, 320);
  const password = String(formData.get("password") ?? "");
  const who = await authenticate(email, password);
  if (!who) {
    await audit(db, { actor: "unknown", action: "login_failed" });
    return { error: "Email or password is incorrect." };
  }

  await startSession(who.email, who.userId);
  await rememberDevice();
  await audit(db, { actor: who.email, action: "login" });
  redirect("/dashboard");
}

export async function logout() {
  await endSession();
  redirect("/login");
}
