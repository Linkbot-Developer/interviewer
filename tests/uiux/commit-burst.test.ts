import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBurst } from "@/components/ui/commit-burst";

// The commit rule of the score control: arrow keys through 1 to 5 must not save four times.

describe("createBurst", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (initial: string | null = null) => {
    const commit = vi.fn();
    return { burst: createBurst<string | null>({ initial, commit }), commit };
  };

  it("commits once, with the last value, after the delay", () => {
    const { burst, commit } = make();
    burst.change("2", 600);
    vi.advanceTimersByTime(300);
    burst.change("3", 600);
    vi.advanceTimersByTime(300);
    burst.change("4", 600);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(599);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("4");
  });

  it("flush commits at once and the timer does not commit a second time", () => {
    const { burst, commit } = make();
    burst.change("5", 600);
    burst.flush();
    expect(commit).toHaveBeenCalledWith("5");
    vi.advanceTimersByTime(5000);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("flush with nothing waiting does nothing", () => {
    const { burst, commit } = make("3");
    burst.flush();
    expect(commit).not.toHaveBeenCalled();
  });

  it("skips a commit that repeats the last committed value", () => {
    const { burst, commit } = make("3");
    burst.change("4", 600);
    burst.change("3", 600); // back to where it started within one burst
    vi.advanceTimersByTime(600);
    expect(commit).not.toHaveBeenCalled();
    burst.change("5", 600);
    burst.flush();
    burst.change("5", 600);
    burst.flush();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("commits null (Clear) like any other value", () => {
    const { burst, commit } = make("4");
    burst.change(null, 600);
    burst.flush();
    expect(commit).toHaveBeenCalledWith(null);
  });

  it("starts a new burst after a commit", () => {
    const { burst, commit } = make();
    burst.change("1", 600);
    vi.advanceTimersByTime(600);
    burst.change("2", 600);
    vi.advanceTimersByTime(600);
    expect(commit.mock.calls).toEqual([["1"], ["2"]]);
  });

  it("reset takes a value from outside, drops the pending commit and counts it as committed", () => {
    const { burst, commit } = make("1");
    burst.change("2", 600);
    burst.reset("4");
    vi.advanceTimersByTime(5000);
    expect(commit).not.toHaveBeenCalled();
    expect(burst.latest).toBe("4");
    burst.change("4", 600);
    burst.flush();
    expect(commit).not.toHaveBeenCalled();
  });

  it("reports the value it shows now, committed or not", () => {
    const { burst } = make("1");
    expect(burst.latest).toBe("1");
    burst.change("3", 600);
    expect(burst.latest).toBe("3");
  });

  it("a flush after the group is gone still delivers the waiting value", () => {
    const { burst, commit } = make();
    burst.change("2", 600);
    burst.flush(); // what the component does on unmount
    expect(commit).toHaveBeenCalledWith("2");
  });

  describe("external (a value passed by the parent)", () => {
    it("takes news from outside and drops a waiting change", () => {
      const { burst, commit } = make("2");
      burst.change("4", 600);
      expect(burst.external("5")).toBe(true);
      expect(burst.latest).toBe("5");
      vi.advanceTimersByTime(1000);
      expect(commit).not.toHaveBeenCalled();
    });

    it("ignores an echo of what is shown", () => {
      const { burst } = make("2");
      burst.change("3", 600);
      expect(burst.external("3")).toBe(false);
      expect(burst.latest).toBe("3");
    });

    it("an echo of the previous commit does not revert a newer pick (r1 M2)", () => {
      const { burst, commit } = make(null);
      burst.change("3", 600);
      vi.advanceTimersByTime(600);
      expect(commit).toHaveBeenCalledWith("3");
      burst.change("4", 600); // the person moves on before the server round trip returns
      expect(burst.external("3")).toBe(false); // the echo of commit 3 arrives
      expect(burst.latest).toBe("4");
      vi.advanceTimersByTime(600);
      expect(commit).toHaveBeenLastCalledWith("4");
      expect(commit).toHaveBeenCalledTimes(2);
    });
  });
});
