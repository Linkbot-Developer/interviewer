import { ConfirmAction } from "@/components/ui/confirm-action";

/**
 * The old two-step button, now ConfirmAction: same props, so f3's candidate page keeps working until it
 * moves to ConfirmAction and passes a question and a consequence. `className` is accepted and ignored
 * (the trigger is a default button and the confirm is the one danger button).
 */
export function ConfirmButton({ label, confirmLabel }: { label: string; confirmLabel: string; className?: string }) {
  return <ConfirmAction label={label} confirmLabel={confirmLabel} />;
}
