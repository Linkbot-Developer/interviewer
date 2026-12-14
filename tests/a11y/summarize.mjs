// Usage: node tests/a11y/summarize.mjs
// Reads .mission/prod-ready/artifacts/a11y/axe-*.json and writes SUMMARY.md (per-page axe counts and rules).
import fs from "node:fs";
import path from "node:path";

const dir = path.join(process.cwd(), ".mission/prod-ready/artifacts", process.env.A11Y_OUT ?? "a11y");
const files = fs.readdirSync(dir).filter((f) => f.startsWith("axe-") && f.endsWith(".json")).sort();
const rows = [];
const byRule = new Map();
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const c = j.violationRuleCounts;
  rows.push({ name: j.name, url: j.url.replace(/\/i\/[^/?#]+/, "/i/<token>").replace(/\/(jobs|candidates)\/[A-Za-z0-9_-]{8,}/, "/$1/<id>"), c, serious: j.seriousOrCritical, review: j.needsReview.length, rules: j.violations.map((v) => `${v.id} (${v.impact}, ${v.nodes.length})`) });
  for (const v of j.violations) {
    const e = byRule.get(v.id) ?? { impact: v.impact, help: v.help, pages: [], nodes: 0 };
    e.pages.push(j.name);
    e.nodes += v.nodes.length;
    byRule.set(v.id, e);
  }
}
let md = "# axe-core results per page and state\n\n";
md += "Reproduce: `tests/a11y/start-server.sh` (fresh DB, port 3313), then `node_modules/.bin/playwright test -c tests/a11y/playwright.config.ts` and `node tests/a11y/summarize.mjs`.\n";
md += "Tags: wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa, best-practice. Counts are rule violations (one rule can hit many nodes).\n\n";
md += "| Page / state | URL | Critical | Serious | Moderate | Minor | Serious+critical | Needs review | Rules (impact, nodes) |\n|---|---|---|---|---|---|---|---|---|\n";
for (const r of rows) md += `| ${r.name} | ${r.url.replace(/^https?:\/\/[^/]+/, "")} | ${r.c.critical} | ${r.c.serious} | ${r.c.moderate} | ${r.c.minor} | **${r.serious}** | ${r.review} | ${r.rules.join(", ") || "none"} |\n`;
md += "\n## By rule\n\n| Rule | Impact | Help | Nodes | States |\n|---|---|---|---|---|\n";
for (const [id, e] of [...byRule].sort((a, b) => ["critical", "serious", "moderate", "minor"].indexOf(a[1].impact) - ["critical", "serious", "moderate", "minor"].indexOf(b[1].impact))) {
  md += `| ${id} | ${e.impact} | ${e.help} | ${e.nodes} | ${[...new Set(e.pages)].join(", ")} |\n`;
}
fs.writeFileSync(path.join(dir, "SUMMARY.md"), md);
console.log(md);
