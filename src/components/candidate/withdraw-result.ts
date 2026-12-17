/** What the page tells the candidate after "Stop and delete my data", from the withdraw route's answer. */
export type WithdrawOutcome = "deleted" | "rate_limited" | "failed" | "offline";

export const withdrawOutcome = (status: number | null): WithdrawOutcome => {
  if (status === null) return "offline";
  if (status === 401 || (status >= 200 && status < 300)) return "deleted";
  if (status === 429) return "rate_limited";
  return "failed";
};

export const WITHDRAW_MESSAGE: Record<Exclude<WithdrawOutcome, "deleted">, string> = {
  rate_limited: "Too many tries. Wait a few minutes and try again.",
  failed: "We could not delete your data. Try again.",
  offline: "We could not delete your data just now. Check your connection and try again.",
};
