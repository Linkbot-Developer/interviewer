"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { IconButton } from "./icon-button";

/**
 * A modal sheet on a native <dialog>: the browser traps focus inside and makes the rest of the page inert,
 * Esc and a click on the backdrop call `onClose`, and focus goes back to the element that had it when the
 * dialog opened. A centred sheet on wide screens, a bottom sheet under 640px. It enters with opacity and an
 * 8px lift (opacity only under reduced motion).
 *
 * Controlled: you own `open`; `onClose` must set it to false. `title` is an h2 that names the dialog;
 * `description` (optional) is read with it; `footer` holds the buttons, one of them primary.
 * Anything you render inside is a client or server component as usual.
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
      // The browser focuses the first focusable element, which is the Close button in the header. Start on
      // the first field instead (or an element marked data-autofocus), so a form can be typed into at once.
      // A dialog without fields keeps the browser's choice.
      el.querySelector<HTMLElement>("[data-autofocus], .ui-dialog-body :is(input:not([type=hidden]), select, textarea)")?.focus();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  // Whatever closed it (our own close(), the form method="dialog", the browser): put focus back, and tell
  // the parent if it still thinks the dialog is open.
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
      // Esc: the parent decides, so the state and the dialog never disagree.
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // A click on the backdrop lands on the dialog element itself; clicks inside land on its children.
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
