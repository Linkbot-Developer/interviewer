"use client";

import { useActionState, useState } from "react";
import { login } from "@/app/login/actions";
import { Button } from "@/components/ui/button";
import { Field, Label } from "@/components/ui/field";
import { Note } from "@/components/ui/note";

export function LoginForm() {
  const [state, action, pending] = useActionState(login, null);
  const [show, setShow] = useState(false);
  const error = state?.error;
  const invalid = error ? ({ "aria-invalid": true, "aria-describedby": "login-error" } as const) : {};
  return (
    <form action={action} className="flex flex-col gap-4">
      {error && (
        <div id="login-error">
          {/* The problem tier is announced (role="alert"). */}
          <Note tier="problem">{error}</Note>
        </div>
      )}
      <Field id="email" name="email" label="Email" type="email" inputMode="email" autoComplete="username" required {...invalid} />
      <div>
        <Label htmlFor="password">
          Password<span className="ui-label-mark"> (required)</span>
        </Label>
        <div className="flex gap-2">
          <input
            className="ui-field min-w-0 flex-1"
            id="password"
            name="password"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            required
            {...invalid}
          />
          {/* Words, not an icon: the label stays "Show" / "Hide" for voice control. */}
          <Button type="button" onClick={() => setShow((s) => !s)} aria-pressed={show} aria-controls="password">
            {show ? "Hide" : "Show"}
            <span className="sr-only"> password</span>
          </Button>
        </div>
      </div>
      <Button variant="primary" loading={pending} className="w-full">
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
