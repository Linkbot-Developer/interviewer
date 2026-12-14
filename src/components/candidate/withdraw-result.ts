/**
 * What the page tells the candidate after "Stop and delete my data", from the withdraw route's answer. Pure, so the tests run it.
 * The outcomes are distinct and only the first says the data is gone:
 * - 200: deleted.
 * - 401: "Session not found." The request carries the link's token, so a page that loaded with a valid link only gets 401 once the
 *   application has been erased already (no session and no live link): the data is gone, and showing "deleted" is right.
 * - 429: rate limited. Nothing was deleted; wait and try again.
 * - anything else (500, a gateway error): nothing was deleted; try again.
 * A request that never got an answer (offline) is its own message.
 */
export type WithdrawOutcome = "deleted" | "rate_limited" | "failed" | "offline";

export const withdrawOutcome = (status: number | null): WithdrawOutcome => {
  if (status === null) return "offline";
  if (status >= 200 && status < 300) return "deleted";
  if (status === 401) return "deleted";
  if (status === 429) return "rate_limited";
  return "failed";
};

/** UI copy for the states in which nothing was deleted. */
export const WITHDRAW_MESSAGE: Record<Exclude<WithdrawOutcome, "deleted">, string> = {
  rate_limited: "Too many tries. Wait a few minutes and try again.",
  failed: "We could not delete your data. Try again.",
  offline: "We could not delete your data just now. Check your connection and try again.",
};
