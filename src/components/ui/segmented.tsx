"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createBurst, type Burst } from "./commit-burst";
import { Icon } from "./icon";

export type SegmentedOption = { value: string; label: ReactNode; description?: ReactNode; ariaLabel?: string };

/**
 * The 1 to 5 score control (variant "segments") and the two-up choice cards (variant "cards").
 * Native radios inside a radiogroup, so arrow keys move and select with no script.
 *
 * `onChange` fires on every change. `onCommit` fires once per burst: `commitDelayMs` after the last
 * change, or at once when focus leaves the group, or on unmount, or from Clear (with null).
 * A commit that would repeat the last committed value is skipped.
 */
export function Segmented({
  name,
  legend,
  options,
  value,
  onChange,
  onCommit,
  commitDelayMs = 600,
  clearLabel,
  variant = "segments",
  disabled,
}: {
  name: string;
  legend: ReactNode;
  options: SegmentedOption[];
  value: string | null;
  onChange?: (v: string | null) => void;
  onCommit?: (v: string | null) => void;
  commitDelayMs?: number;
  clearLabel?: string;
  variant?: "segments" | "cards";
  disabled?: boolean;
}) {
  const [current, setCurrent] = useState<string | null>(value);
  const onCommitRef = useRef(onCommit);
  const group = useRef<HTMLFieldSetElement>(null);
  const burst = useRef<Burst<string | null> | null>(null);
  if (burst.current === null) burst.current = createBurst<string | null>({ initial: value, commit: (v) => onCommitRef.current?.(v) });
  const b = burst.current;

  useEffect(() => {
    onCommitRef.current = onCommit;
  });

  // The parent changed the value on its own (a reload, a reset): take it and drop any pending commit.
  // An echo of our own change is ignored: it equals what we show, or it is the last commit while a
  // newer pick is still waiting (the server round trip of commit N arrives after the person moved to N+1).
  useEffect(() => {
    if (b.external(value)) setCurrent(value);
  }, [value, b]);

  // Leaving the page with a change still waiting must not lose it.
  useEffect(() => () => b.flush(), [b]);

  const pick = (v: string | null) => {
    b.change(v, commitDelayMs);
    setCurrent(v);
    onChange?.(v);
  };

  const clear = () => {
    pick(null);
    b.flush();
    // The Clear button disappears with the value; keep focus inside the group.
    group.current?.querySelector<HTMLInputElement>('input[type="radio"]:not(:disabled)')?.focus();
  };

  return (
    <fieldset
      ref={group}
      role="radiogroup"
      disabled={disabled}
      className="m-0 min-w-0 border-0 p-0"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) b.flush();
      }}
    >
      <legend className="ui-label p-0">{legend}</legend>
      <div className={variant === "cards" ? "ui-cards" : "inline-flex flex-wrap items-center gap-3"}>
        {variant === "cards" ? (
          options.map((o) => (
            <label key={o.value} className="ui-card-opt">
              <input type="radio" name={name} value={o.value} checked={current === o.value} onChange={() => pick(o.value)} aria-label={o.ariaLabel} />
              <span>
                <span className="block text-[15px] leading-[22px] font-semibold">{o.label}</span>
                {o.description && <span className="block text-sm leading-5 text-ink-2">{o.description}</span>}
                <span className="ui-card-selected mt-1 items-center gap-1 text-[13px] font-medium" aria-hidden="true">
                  <Icon name="check" size={14} />
                  Selected
                </span>
              </span>
            </label>
          ))
        ) : (
          <div className="ui-seg-group">
            {options.map((o) => (
              <label key={o.value} className="ui-seg">
                <input type="radio" name={name} value={o.value} checked={current === o.value} onChange={() => pick(o.value)} aria-label={o.ariaLabel} />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
        )}
        {clearLabel && !disabled && current !== null && (
          <button type="button" className="ui-btn ui-btn-quiet ui-btn-sm" onClick={clear}>
            {clearLabel}
          </button>
        )}
      </div>
    </fieldset>
  );
}
