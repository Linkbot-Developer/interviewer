/**
 * Logs a failure as one line: scope, error class and a shortened message.
 * Request bodies, transcripts and credentials are never passed in here.
 */
export function logError(scope: string, error: unknown, extra?: Record<string, string | number | boolean | null | undefined>) {
  const name = error instanceof Error ? error.name : typeof error;
  const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : undefined;
  // Database errors quote the failed statement's parameters, which can be candidate
  // text. Everything from "params:" on is dropped, and the driver's code is kept instead.
  const raw = error instanceof Error ? error.message : "";
  const cut = raw.search(/\bparams:/i);
  const message = (cut >= 0 ? raw.slice(0, cut) : raw).replace(/\s+/g, " ").trim().slice(0, 160);
  const cause = (error as { cause?: { code?: unknown } })?.cause;
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), scope, error: name, status, code, message, ...extra }));
}

export function logInfo(scope: string, message: string, extra?: Record<string, string | number | boolean | null | undefined>) {
  console.log(JSON.stringify({ level: "info", at: new Date().toISOString(), scope, message, ...extra }));
}

/** Removes the bound parameters that database errors carry: they can be candidate text. */
export function scrubLogArg(arg: unknown, depth = 0): unknown {
  if (typeof arg === "string") return arg.replace(/\bparams:[\s\S]*$/i, "params: [removed]");
  if (depth > 4 || arg === null || typeof arg !== "object") return arg;
  if (Array.isArray(arg)) return arg.map((x) => scrubLogArg(x, depth + 1));
  if (arg instanceof Error) {
    const cause = (arg as { cause?: unknown }).cause;
    const carries = (e: unknown): boolean =>
      e instanceof Error && ("params" in e || /\bparams:/i.test(e.message) || /\bparams:/i.test(e.stack ?? "") || carries((e as { cause?: unknown }).cause) || Boolean((e as { errors?: unknown[] }).errors?.some?.(carries)));
    if (!carries(arg)) return arg;
    const code = (cause as { code?: unknown } | undefined)?.code;
    const message = String(scrubLogArg(arg.message));
    return { error: arg.name, message: message.replace(/\s+/g, " ").slice(0, 300), code: typeof code === "string" ? code : undefined, digest: (arg as { digest?: unknown }).digest };
  }
  // Plain objects that wrap an error or carry parameters themselves, e.g. { error } or { cause }.
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(arg)) out[k] = k === "params" ? "[removed]" : scrubLogArg(v, depth + 1);
  return out;
}

/**
 * The framework prints uncaught errors itself, so every console.error and console.warn
 * in this process goes through the scrubber, not only our own logError calls.
 */
export function installLogScrubber() {
  const holder = globalThis as unknown as { __interviewerLogScrubber?: boolean };
  if (holder.__interviewerLogScrubber) return;
  holder.__interviewerLogScrubber = true;
  for (const level of ["error", "warn", "log"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => original(...args.map((a) => scrubLogArg(a)));
  }
}
