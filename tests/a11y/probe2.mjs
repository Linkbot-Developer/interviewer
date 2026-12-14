// One-off: isolate what makes the job page scroll horizontally at 320px.
import { chromium } from "@playwright/test";
import fs from "node:fs";
const seed = JSON.parse(fs.readFileSync(`.mission/prod-ready/artifacts/${process.env.A11Y_OUT ?? "a11y"}/seed.json`, "utf8"));
const b = await chromium.launch({ channel: "chrome" });
const p = await (await b.newContext({ viewport: { width: 320, height: 256 } })).newPage();
await p.goto("http://localhost:3313/login");
await p.getByLabel("Email").fill("qa@example.com");
await p.getByLabel("Password").fill("mission-test-password-1");
await p.getByRole("button", { name: "Sign in" }).click();
await p.waitForURL("**/dashboard**");
await p.goto(`http://localhost:3313/dashboard/jobs/${seed.jobId}`);
await p.waitForLoadState("networkidle");
console.log(await p.evaluate(() => {
  const w = () => document.documentElement.scrollWidth;
  const out = { all: w(), body: document.body.scrollWidth };
  const main = document.querySelector("main");
  out.mainChildren = [...main.children].map((c) => `${c.tagName.toLowerCase()}.${String(c.className).slice(0, 30)}`);
  out.perChildHidden = [...main.children].map((c) => { const d = c.style.display; c.style.display = "none"; const v = w(); c.style.display = d; return `${c.tagName.toLowerCase()}: ${v}`; });
  const tbl = document.querySelector("table"); const card = tbl.parentElement;
  out.cardBox = [Math.round(card.getBoundingClientRect().width), card.scrollWidth, getComputedStyle(card).overflowX];
  out.cardsWithOverflow = [...document.querySelectorAll(".card")].map((c) => `${Math.round(c.getBoundingClientRect().width)}/${c.scrollWidth}`);
  const sr=document.querySelector('table .sr-only'); out.srOnlyBox=sr&&[Math.round(sr.getBoundingClientRect().left),getComputedStyle(sr).position];
  document.querySelectorAll('table .sr-only').forEach(e=>e.style.display='none'); out.afterHidingSrOnly=w();
  return out;
}));
await b.close();
