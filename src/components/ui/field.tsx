import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cx } from "./cx";
import { Icon } from "./icon";

export function Label({ htmlFor, optional, children }: { htmlFor: string; optional?: boolean; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="ui-label">
      {children}
      {optional && <span className="ui-label-mark"> (optional)</span>}
    </label>
  );
}

export function Help({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="ui-help">
      {children}
    </p>
  );
}

/** Icon plus words. With `live` it is role="alert", so it is announced when it appears. */
export function FieldError({ id, live, children }: { id?: string; live?: boolean; children: ReactNode }) {
  return (
    <p id={id} className="ui-error" role={live ? "alert" : undefined}>
      <Icon name="alert" size={16} />
      <span>{children}</span>
    </p>
  );
}

type FieldBase = {
  id: string;
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  /** Native required, and "(required)" after the label. */
  required?: boolean;
};
type Controls = {
  input: Omit<InputHTMLAttributes<HTMLInputElement>, keyof FieldBase> & { as?: "input" };
  textarea: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, keyof FieldBase> & { as: "textarea" };
  select: Omit<SelectHTMLAttributes<HTMLSelectElement>, keyof FieldBase> & { as: "select" };
};
export type FieldProps = FieldBase & (Controls["input"] | Controls["textarea"] | Controls["select"]);

/**
 * Label, control, help and error as one unit. Wires aria-describedby and aria-invalid.
 * Server-safe: no state. `as` picks the control (default "input").
 */
export function Field(props: FieldProps) {
  const { id, label, help, error, required, ...control } = props;
  const helpId = help ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [helpId, errorId, control["aria-describedby"]].filter(Boolean).join(" ") || undefined;
  const common = {
    id,
    required,
    "aria-invalid": error ? true : control["aria-invalid"],
    "aria-describedby": describedBy,
  } as const;

  let element: ReactNode;
  if (control.as === "textarea") {
    const { as: _as, className, ...rest } = control;
    element = <textarea {...rest} {...common} className={cx("ui-field", className)} />;
  } else if (control.as === "select") {
    const { as: _as, className, ...rest } = control;
    element = <select {...rest} {...common} className={cx("ui-field", className)} />;
  } else {
    const { as: _as, className, ...rest } = control;
    element = <input {...rest} {...common} className={cx("ui-field", className)} />;
  }

  return (
    <div>
      <Label htmlFor={id}>
        {label}
        {required && <span className="ui-label-mark"> (required)</span>}
      </Label>
      {element}
      {help && <Help id={helpId}>{help}</Help>}
      {error && (
        <FieldError id={errorId} live>
          {error}
        </FieldError>
      )}
    </div>
  );
}
