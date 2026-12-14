export type Burst<T> = {
  /** The value shown now, committed or not. */
  readonly latest: T;
  /** The last value that was committed (or taken from outside). A late echo of it is not news. */
  readonly committed: T;
  /** A new value: (re)starts the timer; `delayMs` after the last change it commits. */
  change(value: T, delayMs: number): void;
  /** Commits a waiting change now. Safe to call when nothing is waiting. */
  flush(): void;
  /** The value came from outside: take it as committed and drop anything waiting. */
  reset(value: T): void;
  /**
   * The parent passed a value. Returns true when it is news and was taken (as `reset`), false when it is an
   * echo: equal to what is shown, or to the last commit while a newer pick is waiting (the server round trip
   * of commit N arriving after the person moved to N+1).
   */
  external(value: T): boolean;
};

/**
 * Turns a burst of changes into one commit: a score moved with the arrow keys through 1 to 5 saves once.
 * A commit that would repeat the last committed value is skipped. No DOM and no React, so it is testable alone.
 */
export function createBurst<T>({ initial, commit }: { initial: T; commit: (value: T) => void }): Burst<T> {
  let latest = initial;
  let committed = initial;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const flush = () => {
    stop();
    if (!dirty) return;
    dirty = false;
    if (latest === committed) return;
    committed = latest;
    commit(latest);
  };

  return {
    get latest() {
      return latest;
    },
    get committed() {
      return committed;
    },
    change(value, delayMs) {
      latest = value;
      dirty = true;
      stop();
      timer = setTimeout(flush, delayMs);
    },
    flush,
    reset(value) {
      stop();
      dirty = false;
      latest = value;
      committed = value;
    },
    external(value) {
      if (value === latest || value === committed) return false;
      stop();
      dirty = false;
      latest = value;
      committed = value;
      return true;
    },
  };
}
