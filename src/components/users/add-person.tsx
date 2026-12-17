"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { AddUserForm } from "./add-user-form";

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
