// Wave 7 diagnostic: lists candidate links on the job page and shows the review headings of each, to find one with a session summary.
import { chromium } from "@playwright/test";
import fs from "node:fs";
const out = process.env.A11Y_OUT ?? "a11y";
const dir = `.mission/prod-ready/artifacts/${out}`;
const seed = JSON.parse(fs.readFileSync(`${dir}/seed.json`, "utf8"));
const b = await chromium.launch({ channel: "chrome" });
const c = await b.newContext({ baseURL: "http://localhost:3313" });
await c.addCookies(JSON.parse(fs.readFileSync(`${dir}/.auth.json`, "utf8")).cookies);
const p = await c.newPage();
await p.goto(`/dashboard/jobs/${seed.jobId}`);
const links = await p.locator('a[href*="/dashboard/candidates/"]').evaluateAll((as) => as.map((a) => ({ text: a.textContent.trim().slice(0, 40), href: a.getAttribute("href") })));
console.log(JSON.stringify(links));
for (const l of links.slice(0, 8)) {
  await p.goto(l.href);
  const hs = await p.locator("h1,h2,h3").allInnerTexts();
  console.log(l.text, "->", hs.includes("Session summary") ? "HAS Session summary" : "no summary", "|", (await p.locator("main").innerText()).match(/Status[^\n]*/)?.[0] ?? "");
}
await b.close();
