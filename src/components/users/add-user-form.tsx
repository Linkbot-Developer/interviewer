"use client";

import { useActionState, useState } from "react";
import { createUser, type UserActionResult } from "@/app/dashboard/users/actions";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Note } from "@/components/ui/note";

/**
 * Add a person. React clears an uncontrolled form after every action, so name, email and role are kept in
 * state and used as the defaults: a refused attempt keeps what was typed, a successful one empties them.
 * The password is never kept.
 */
export function AddUserForm({ onDone }: { onDone?: (message: string) => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("recruiter");
  const [state, action, pending] = useActionState<UserActionResult | null, FormData>(async (prev, formData) => {
    const result = await createUser(prev, formData);
    if (result.ok) {
      setName("");
      setEmail("");
      setRole("recruiter");
      onDone?.(result.message);
    }
    return result;
  }, null);

  return (
    <form action={action} className="flex flex-col gap-4">
      <Field id="new-name" name="name" label="Name" autoComplete="off" required defaultValue={name} onChange={(e) => setName(e.target.value)} />
      <Field
        id="new-email"
        name="email"
        label="Email"
        type="email"
        inputMode="email"
        autoComplete="off"
        required
        defaultValue={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <Field as="select" id="new-role" name="role" label="Role" defaultValue={role} onChange={(e) => setRole(e.target.value)}>
        <option value="recruiter">Recruiter</option>
        <option value="admin">Administrator</option>
      </Field>
      <Field
        id="new-password"
        name="password"
        label="Temporary password"
        type="password"
        autoComplete="new-password"
        help="At least 12 characters."
        required
      />
      <Button variant="primary" loading={pending}>
        {pending ? "Adding…" : "Add person"}
      </Button>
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
    </form>
  );
}
