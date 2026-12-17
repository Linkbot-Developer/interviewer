"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { IconButton } from "./icon-button";

/**
 * A controlled modal sheet on a native <dialog>. Esc and a backdrop click call `onClose`, which must set
 * `open` to false. Opening focuses the first field or a `data-autofocus` element; closing returns focus
 * to the element that opened it.
 */
export function DialogSheet({
  open,
  onClose,
  title,
  description,
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const openRef = useRef(open);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    openRef.current = open;
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      el.showModal();
      el.querySelector<HTMLElement>("[data-autofocus], .ui-dialog-body :is(input:not([type=hidden]), select, textarea)")?.focus();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const closed = () => {
      opener.current?.focus();
      opener.current = null;
      if (openRef.current) onCloseRef.current();
    };
    el.addEventListener("close", closed);
    return () => {
      el.removeEventListener("close", closed);
      if (el.open) el.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="ui-dialog"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ui-dialog-head">
        <div className="min-w-0">
          <h2 id={titleId} className="text-title3">
            {title}
          </h2>
          {description && (
            <p id={descId} className="text-body mt-1 text-ink-2">
              {description}
            </p>
          )}
        </div>
        <IconButton icon="x" label="Close" variant="quiet" onClick={onClose} />
      </div>
      <div className="ui-dialog-body">{children}</div>
      {footer && <div className="ui-dialog-foot">{footer}</div>}
    </dialog>
  );
}
