"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { createFeed, revokeFeed } from "@/lib/calendar-feed";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { appUrl, isProduction } from "@/lib/env";

export type FeedResult = { ok: true; url: string } | { ok: false; error: string };

/** Makes the signed-in person's calendar feed link, shown once. Any earlier link of theirs stops working. */
export async function createFeedAction(): Promise<FeedResult> {
  const who = await requireRecruiter();
  let base = appUrl();
  if (!base) {
    if (isProduction()) return { ok: false, error: "Set APP_URL to this site's public address before making a feed link." };
    const host = (await headers()).get("host") ?? "localhost:3000";
    base = `${host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https"}://${host}`;
  }
  const db = await getDb();
  const token = await createFeed(db, who.email);
  await audit(db, { actor: who.email, action: "calendar_feed_changed", detail: "link made" });
  revalidatePath("/dashboard/interviews");
  return { ok: true, url: `${base}/feed/${token}` };
}

/** Turns the signed-in person's feed off. Calendars subscribed to it stop updating. */
export async function revokeFeedAction(): Promise<void> {
  const who = await requireRecruiter();
  const db = await getDb();
  await revokeFeed(db, who.email);
  await audit(db, { actor: who.email, action: "calendar_feed_changed", detail: "turned off" });
  revalidatePath("/dashboard/interviews");
}
