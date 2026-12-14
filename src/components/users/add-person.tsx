"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { AddUserForm } from "./add-user-form";

/**
 * The one primary action of the Users page: "Add person" opens the form in a dialog (one thing at a time).
 * On success the dialog closes, focus returns to the button, the new person appears in the list, and the
 * result is announced to screen readers.
 */
export function AddPerson() {
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState("");
  return (
    <>
      <Button variant="primary" icon="user" onClick={() => setOpen(true)}>
        Add person
      </Button>
      <DialogSheet open={open} onClose={() => setOpen(false)} title="Add a person" description="They sign in with the email and temporary password you set.">
        <AddUserForm
          onDone={(message) => {
            setSaid(message);
            setOpen(false);
          }}
        />
      </DialogSheet>
      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}
