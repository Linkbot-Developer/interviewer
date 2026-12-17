import type { UserActionResult } from "@/app/dashboard/users/actions";
import { Note } from "@/components/ui/note";

export function ActionResult({ state }: { state: UserActionResult | null }) {
  return (
    <div aria-live="polite" className="empty:hidden">
      {state &&
        (state.ok ? (
          <Note tier="info" icon="check" role="status">
            {state.message}
          </Note>
        ) : (
          <Note tier="problem">{state.error}</Note>
        ))}
    </div>
  );
}
