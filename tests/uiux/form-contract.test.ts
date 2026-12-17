import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// D6: the server actions read form fields by name, and nothing else ties those names to the markup.
// Rename an input and the action silently receives nothing. This test keeps the two in step.

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

function walk(dir: string, keep: (file: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, keep));
    else if (keep(full)) out.push(full);
  }
  return out;
}

const norm = (p: string) => p.split(path.sep).join("/");
const components = walk(path.join(ROOT, "src/components"), (f) => f.endsWith(".tsx"));
const pages = walk(path.join(ROOT, "src/app"), (f) => norm(f).endsWith("/page.tsx"));
const markup = (files: string[]) => files.map((f) => stripComments(readFileSync(f, "utf8"))).join("\n");

/** Drops comments, so a key mentioned in one is neither required (action side) nor satisfied (markup side). */
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

/** The top-level keys of `const <name> = z.object({ ... })`: what Object.fromEntries(formData) must supply. */
function schemaKeys(source: string, name: string): string[] {
  const start = source.search(new RegExp(`const\\s+${name}\\s*=\\s*z\\.object\\(\\{`));
  if (start < 0) return [];
  const body = source.slice(source.indexOf("{", start));
  let depth = 0;
  let end = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  const keys: string[] = [];
  let level = 0;
  for (const line of body.slice(1, end).split("\n")) {
    if (level === 0) {
      const m = /^\s*([A-Za-z_]\w*)\s*:/.exec(line);
      if (m) keys.push(m[1]!);
    }
    for (const ch of line) level += "([{".includes(ch) ? 1 : ")]}".includes(ch) ? -1 : 0;
  }
  return keys;
}

/** The keys of a schema the file imports from "@/…" (a "use server" file cannot export one, so it is shared from a lib module). */
function importedSchemaKeys(source: string, name: string): string[] {
  if (schemaKeys(source, name).length > 0) return [];
  const from = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"@/([^"]+)"`).exec(source)?.[1];
  const file = from ? [`src/${from}.ts`, `src/${from}.tsx`].find((f) => existsSync(path.join(ROOT, f))) : undefined;
  return file ? schemaKeys(stripComments(read(file)), name) : [];
}

/**
 * Keys an action file reads: formData.get("x") as exact names, formData.get(`x_${y}`) as prefixes, and the keys of
 * the zod schema in `schema.safeParse(Object.fromEntries(formData))` as exact names. Comments are ignored.
 */
function readKeys(raw: string): { exact: string[]; prefixes: string[] } {
  const source = stripComments(raw);
  const exact = [...source.matchAll(/formData\.get(?:All)?\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1]!);
  const prefixes = [...source.matchAll(/formData\.get(?:All)?\(\s*`([^`$]+)\$\{/g)].map((m) => m[1]!);
  for (const m of source.matchAll(/(\w+)\.safeParse\(\s*Object\.fromEntries\(\s*formData\s*\)/g)) exact.push(...schemaKeys(source, m[1]!), ...importedSchemaKeys(source, m[1]!));
  return { exact: [...new Set(exact)].sort(), prefixes: [...new Set(prefixes)].sort() };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasName = (html: string, key: string) => new RegExp(`name=(?:"${escape(key)}"|'${escape(key)}'|\\{"${escape(key)}"\\})`).test(html);
const hasNamePrefix = (html: string, prefix: string) => new RegExp(`name=\\{\`${escape(prefix)}`).test(html);

function missing(actionFile: string, html: string): string[] {
  const { exact, prefixes } = readKeys(read(actionFile));
  return [
    ...exact.filter((k) => !hasName(html, k)).map((k) => `name="${k}"`),
    ...prefixes.filter((p) => !hasNamePrefix(html, p)).map((p) => `name={\`${p}\${…}\`}`),
  ];
}

describe("form contract: every formData key has an input with that name", () => {
  it("finds the keys it is meant to check (guards against a scan that matches nothing)", () => {
    const dash = readKeys(read("src/app/dashboard/actions.ts"));
    expect(dash.exact).toEqual(
      expect.arrayContaining(["note", "score", "agencyName", "accentColor", "retentionDays", "privacyContact", "logo", "removeLogo", "meetingRef", "transcriptRef", "calendarProvider"]),
    );
    expect(dash.prefixes).toContain("transcript_");
    // createJob reads Object.fromEntries(formData): its keys come from the zod schema.
    expect(dash.exact).toEqual(expect.arrayContaining(["title", "description", "seniority", "lengthMinutes", "language"]));
    const users = readKeys(read("src/app/dashboard/users/actions.ts"));
    expect(users.exact).toEqual(expect.arrayContaining(["email", "name", "password", "role", "userId"]));
    expect(components.length).toBeGreaterThan(5);
    expect(pages.length).toBeGreaterThan(5);
  });

  it("src/app/dashboard/actions.ts: all keys appear as name= in src/components/** or a page.tsx", () => {
    expect(missing("src/app/dashboard/actions.ts", markup([...components, ...pages]))).toEqual([]);
  });

  it("src/app/dashboard/invites/actions.ts: all keys appear as name= in src/components/** or a page.tsx", () => {
    expect(readKeys(read("src/app/dashboard/invites/actions.ts")).exact).toEqual(expect.arrayContaining(["candidateId", "timeFactor", "name", "email"]));
    expect(missing("src/app/dashboard/invites/actions.ts", markup([...components, ...pages]))).toEqual([]);
  });

  // email, name and password also exist on the login form, so for this file the match is limited to the
  // Users page and its components: otherwise the login form would satisfy it by accident.
  // The page must exist: with no Users files the test fails instead of skipping.
  const usersFiles = [
    ...walk(path.join(ROOT, "src/components"), (f) => norm(f).includes("/components/users/") && f.endsWith(".tsx")),
    ...pages.filter((f) => norm(f).includes("/dashboard/settings/users/") || norm(f).includes("/dashboard/users/")),
  ];
  it("src/app/dashboard/users/actions.ts: all keys appear as name= on the Users page", () => {
    expect(usersFiles.some((f) => norm(f).endsWith("/dashboard/settings/users/page.tsx"))).toBe(true);
    expect(missing("src/app/dashboard/users/actions.ts", markup(usersFiles))).toEqual([]);
  });

  it("ignores comments on both sides", () => {
    expect(readKeys('// formData.get("ghost")\n/* formData.get("ghost2") */ formData.get("real")').exact).toEqual(["real"]);
    expect(missing("src/app/dashboard/actions.ts", stripComments('{/* name="score" */}'))).toContain('name="score"');
    expect(hasName(stripComments('<input name="a" /> // name="b"'), "b")).toBe(false);
  });

  it("reads the keys of the schema behind Object.fromEntries(formData)", () => {
    const src = 'const s = z.object({\n  a: z.string(),\n  b: z.enum(X),\n  c: z.coerce.number().refine((n) => n > 1, "x"),\n});\nasync function f(_p, formData) { s.safeParse(Object.fromEntries(formData)); }';
    expect(readKeys(src).exact).toEqual(["a", "b", "c"]);
  });

  it("a key with no input is reported (the check itself can fail)", () => {
    expect(missing("src/app/dashboard/actions.ts", '<input name="note" />')).toContain('name="score"');
    expect(existsSync(path.join(ROOT, "src/app/dashboard/actions.ts"))).toBe(true);
  });
});
