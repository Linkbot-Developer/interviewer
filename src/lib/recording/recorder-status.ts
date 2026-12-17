type RecorderStatus = { state: "off" | "recording" | "saving" | "saved" | "unsaved"; pending: number };

let status: RecorderStatus = { state: "off", pending: 0 };
const listeners = new Set<() => void>();

export function setStatus(next: Partial<RecorderStatus>) {
  status = { ...status, ...next };
  listeners.forEach((l) => l());
}

export const recorderStatus = {
  get: () => status,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** Asks before the page is left while pieces wait for upload. */
export function warnOnLeave(e: BeforeUnloadEvent) {
  if (status.pending > 0) {
    e.preventDefault();
    e.returnValue = "";
  }
}
