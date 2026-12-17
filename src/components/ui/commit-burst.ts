export type Burst<T> = {
  readonly latest: T;
  readonly committed: T;
  /** Shows `value` and commits it `delayMs` after the last change. */
  change(value: T, delayMs: number): void;
  flush(): void;
  /** Takes `value` as committed and drops any waiting change. */
  reset(value: T): void;
  /**
   * Takes a value from the parent as `reset` does and returns true, unless it is an echo: equal to the
   * shown value, or to the last commit while a newer change waits. Then it returns false.
   */
  external(value: T): boolean;
};

/** Turns a burst of changes into one commit, skipping a commit that would repeat the last committed value. */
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

  const reset = (value: T) => {
    stop();
    dirty = false;
    latest = value;
    committed = value;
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
    reset,
    external(value) {
      if (value === latest || value === committed) return false;
      reset(value);
      return true;
    },
  };
}
