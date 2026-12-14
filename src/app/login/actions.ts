"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { authenticate, endSession, knownDevice, rememberDevice, startSession } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { SESSION_SECRET_MIN, capabilities, sessionSecretOk } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { withinLimit } from "@/lib/rate-limit";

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
  // Two limits, both stored in the database: one per client address, and one
  // across all addresses so rotating addresses does not give unlimited guesses.
  // Without a trusted proxy every client shares one address, so only the overall limits apply.
  const ip = clientIp(await headers());
  // A browser that has signed in before has its own small budget and is not subject to
  // the shared limits, so someone flooding the form with wrong passwords cannot keep the
  // recruiter out. The marker cannot be forged and is only issued after a successful sign-in.
  const device = await knownDevice();
  if (device) {
    if (!(await withinLimit(db, `login:device:${device}`, 10, WINDOW_MS))) return { error: "Too many attempts. Wait a few minutes and try again." };
    return finishLogin(db, formData);
  }
  const perClient = ip === "direct" || (await withinLimit(db, `login:ip:${ip}`, 8, WINDOW_MS));
  // The overall cap is what bounds guessing when addresses cannot be told apart.
  // It can be used to keep the recruiter out, so behind a trusted proxy (where the
  // per-address limit works) it is set far higher.
  const overall = await withinLimit(db, "login:all", ip === "direct" ? 30 : 300, WINDOW_MS);
  const hourly = await withinLimit(db, "login:all:hour", ip === "direct" ? 90 : 900, 6 * WINDOW_MS);
  if (!perClient || !overall || !hourly) return { error: "Too many attempts. Wait a few minutes and try again." };
  return finishLogin(db, formData);
}

async function finishLogin(db: Awaited<ReturnType<typeof getDb>>, formData: FormData): Promise<{ error: string }> {
  const email = String(formData.get("email") ?? "").slice(0, 320);
  const password = String(formData.get("password") ?? "");
  // A disabled account, an unknown email and a wrong password all end here with the same answer.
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
