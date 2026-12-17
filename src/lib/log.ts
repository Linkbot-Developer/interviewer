type LogFields = Record<string, string | number | boolean | null | undefined>;

const PARAMS = /\bparams:/i;

/**
 * Logs a failure as one JSON line: scope, error class, HTTP status, driver code and a shortened message
 * cut before any "params:" part.
 */
export function logError(scope: string, error: unknown, extra?: LogFields) {
  const name = error instanceof Error ? error.name : typeof error;
  const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : undefined;
  const raw = error instanceof Error ? error.message : "";
  const cut = raw.search(PARAMS);
  const message = (cut >= 0 ? raw.slice(0, cut) : raw).replace(/\s+/g, " ").trim().slice(0, 160);
  const cause = (error as { cause?: { code?: unknown } })?.cause;
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), scope, error: name, status, code, message, ...extra }));
}

export function logInfo(scope: string, message: string, extra?: LogFields) {
  console.log(JSON.stringify({ level: "info", at: new Date().toISOString(), scope, message, ...extra }));
}

function carriesParams(e: unknown): boolean {
  return (
    e instanceof Error &&
    ("params" in e || PARAMS.test(e.message) || PARAMS.test(e.stack ?? "") || carriesParams((e as { cause?: unknown }).cause) || Boolean((e as { errors?: unknown[] }).errors?.some?.(carriesParams)))
  );
}

/** Removes the bound statement parameters that database errors carry, from strings, errors and nested objects. */
export function scrubLogArg(arg: unknown, depth = 0): unknown {
  if (typeof arg === "string") return arg.replace(/\bparams:[\s\S]*$/i, "params: [removed]");
  if (depth > 4 || arg === null || typeof arg !== "object") return arg;
  if (Array.isArray(arg)) return arg.map((x) => scrubLogArg(x, depth + 1));
  if (arg instanceof Error) {
    if (!carriesParams(arg)) return arg;
    const code = ((arg as { cause?: unknown }).cause as { code?: unknown } | undefined)?.code;
    const message = String(scrubLogArg(arg.message));
    return { error: arg.name, message: message.replace(/\s+/g, " ").slice(0, 300), code: typeof code === "string" ? code : undefined, digest: (arg as { digest?: unknown }).digest };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(arg)) out[k] = k === "params" ? "[removed]" : scrubLogArg(v, depth + 1);
  return out;
}

/** Routes every console.error, console.warn and console.log of this process through scrubLogArg, once. */
export function installLogScrubber() {
  const holder = globalThis as unknown as { __interviewerLogScrubber?: boolean };
  if (holder.__interviewerLogScrubber) return;
  holder.__interviewerLogScrubber = true;
  for (const level of ["error", "warn", "log"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => original(...args.map((a) => scrubLogArg(a)));
  }
}
