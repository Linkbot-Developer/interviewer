// Wave 2 diagnostic: names the one input/textarea/select without a label on the draft guide editor.
// Usage: A11Y_OUT=a11y-wave2 node tests/a11y/probe3.mjs   (server on :3313 with the seeded DB)
import { chromium } from "@playwright/test";
import fs from "node:fs";
const out = process.env.A11Y_OUT ?? "a11y";
const dir = `.mission/prod-ready/artifacts/${out}`;
const seed = JSON.parse(fs.readFileSync(`${dir}/seed.json`, "utf8"));
const b = await chromium.launch({ channel: "chrome" });
const c = await b.newContext({ baseURL: "http://localhost:3313" });
await c.addCookies(JSON.parse(fs.readFileSync(`${dir}/.auth.json`, "utf8")).cookies);
const p = await c.newPage();
await p.goto(`/dashboard/jobs/${seed.draftJobId}`);
console.log(JSON.stringify(await p.evaluate(() => [...document.querySelectorAll("input,textarea,select")].filter((e) => !e.labels?.length && !e.getAttribute("aria-label") && !e.getAttribute("aria-labelledby")).map((e) => e.outerHTML.slice(0, 160)))));
await b.close();
