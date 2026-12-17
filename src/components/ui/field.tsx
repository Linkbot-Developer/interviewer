import { createElement, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cx, joinIds } from "./cx";
import { Icon } from "./icon";

export function Label({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="ui-label">
      {children}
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
  required?: boolean;
};
type Controls = {
  input: Omit<InputHTMLAttributes<HTMLInputElement>, keyof FieldBase> & { as?: "input" };
  textarea: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, keyof FieldBase> & { as: "textarea" };
  select: Omit<SelectHTMLAttributes<HTMLSelectElement>, keyof FieldBase> & { as: "select" };
};
type FieldProps = FieldBase & (Controls["input"] | Controls["textarea"] | Controls["select"]);

/** Label, control (`as`, default "input"), help and error as one unit, wired with aria-describedby and aria-invalid. */
export function Field(props: FieldProps) {
  const { id, label, help, error, required, as = "input", className, ...rest } = props;
  const helpId = help ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const control = createElement(as, {
    ...rest,
    id,
    required,
    "aria-invalid": error ? true : rest["aria-invalid"],
    "aria-describedby": joinIds(helpId, errorId, rest["aria-describedby"]),
    className: cx("ui-field", className),
  });

  return (
    <div>
      <Label htmlFor={id}>
        {label}
        {required && <span className="ui-label-mark"> (required)</span>}
      </Label>
      {control}
      {help && <Help id={helpId}>{help}</Help>}
      {error && (
        <FieldError id={errorId} live>
          {error}
        </FieldError>
      )}
    </div>
  );
}
