import { Icon } from "./icon";

/** Inline save feedback next to a control, with Retry outside the live region. */
export function SaveStatus({
  state,
  at,
  onRetry,
  errorText = "Could not save.",
}: {
  state: "idle" | "saving" | "saved" | "error";
  /** Already formatted, shown after "Saved": "14:32". */
  at?: string;
  onRetry?: () => void;
  errorText?: string;
}) {
  return (
    <span className="text-caption inline-flex flex-wrap items-center gap-x-3 gap-y-1 font-medium">
      <span role="status" className="inline-flex items-center gap-1.5">
        {state === "saving" && <span className="text-ink-3">Saving…</span>}
        {state === "saved" && (
          <span className="num inline-flex items-center gap-1.5 text-ok">
            <Icon name="check" size={14} />
            {at ? `Saved ${at}` : "Saved"}
          </span>
        )}
        {state === "error" && (
          <span className="inline-flex items-center gap-1.5 text-problem">
            <Icon name="alert" size={14} />
            {errorText}
          </span>
        )}
      </span>
      {state === "error" && onRetry && (
        <button type="button" className="ui-btn ui-btn-quiet ui-btn-sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </span>
  );
}
