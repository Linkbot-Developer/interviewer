"use client";

import { useActionState, useState } from "react";
import {
  changeUserRole,
  disableUser,
  enableUser,
  resetUserPassword,
  type UserActionResult,
} from "@/app/dashboard/users/actions";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { Disclosure } from "@/components/ui/sheet";
import { StatusChip } from "@/components/ui/status-chip";

export type PersonRow = {
  id: string;
  name: string;
  email: string;
  role: "admin" | "recruiter";
  disabled: boolean;
  /** Formatted on the server, so the server and the browser print the same text. */
  added: string;
  self: boolean;
};

export function RoleChip({ role }: { role: "admin" | "recruiter" }) {
  return (
    <span className="ui-chip">
      <Icon name={role === "admin" ? "shield" : "user"} size={14} />
      {role === "admin" ? "Administrator" : "Recruiter"}
    </span>
  );
}

/**
 * One person as a row: name and email, the role, and (when disabled) a Disabled chip. The actions an
 * administrator has on them (reset password, change role, disable or enable) sit one level deeper, in the
 * row's disclosure. All four share one result region, announced politely; an error is announced at once
 * (role="alert"). The disable and role controls are not offered on your own row: the server refuses them
 * too, and says why.
 */
export function UserRow({ person }: { person: PersonRow }) {
  const { id, name, email, role, disabled, added, self } = person;
  const [resetting, setResetting] = useState(false);
  const [state, dispatch, pending] = useActionState<UserActionResult | null, FormData>(async (_prev, formData) => {
    let result: UserActionResult;
    switch (formData.get("do")) {
      case "disable":
        result = await disableUser(null, formData);
        break;
      case "enable":
        result = await enableUser(null, formData);
        break;
      case "reset":
        result = await resetUserPassword(null, formData);
        if (result.ok) setResetting(false);
        break;
      case "role":
        result = await changeUserRole(null, formData);
        break;
      default:
        result = { ok: false, error: "That action is not available." };
    }
    return result;
  }, null);

  const other = role === "admin" ? "recruiter" : "admin";
  const who = name || email;

  return (
    <li>
      <Disclosure
        summary={
          <>
            <span className="block">
              {who}
              {self && <span className="font-normal text-ink-2"> (you)</span>}
            </span>
            <span className="text-caption block font-normal break-all text-ink-2">{email}</span>
          </>
        }
        meta={
          <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            <RoleChip role={role} />
            {disabled && <StatusChip status="disabled" />}
          </span>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="text-caption text-ink-3">Added {added}</p>

          <div className="flex flex-wrap items-start gap-3">
            {!resetting && (
              <Button size="sm" aria-label={`Reset password for ${who}`} disabled={pending} onClick={() => setResetting(true)} type="button">
                Reset password
              </Button>
            )}

            {!self && disabled && (
              <form action={dispatch}>
                <input type="hidden" name="do" value="enable" />
                <input type="hidden" name="userId" value={id} />
                <Button size="sm" aria-label={`Enable ${who}`} disabled={pending}>
                  Enable
                </Button>
              </form>
            )}

            {!self && !disabled && (
              <>
                <form action={dispatch}>
                  <input type="hidden" name="do" value="role" />
                  <input type="hidden" name="userId" value={id} />
                  <input type="hidden" name="role" value={other} />
                  <ConfirmAction
                    tone="default"
                    label={other === "admin" ? `Make ${who} an administrator` : `Make ${who} a recruiter`}
                    confirmLabel={other === "admin" ? `Yes, make ${who} an administrator` : `Yes, make ${who} a recruiter`}
                    question={other === "admin" ? `Make ${who} an administrator?` : `Make ${who} a recruiter?`}
                    consequence={
                      other === "admin"
                        ? "Administrators can add people, reset passwords, change roles and disable accounts."
                        : `${who} can no longer manage people. Their reviews, decisions and notes stay.`
                    }
                    pending={pending}
                  />
                </form>
                <form action={dispatch}>
                  <input type="hidden" name="do" value="disable" />
                  <input type="hidden" name="userId" value={id} />
                  <ConfirmAction
                    label={`Disable ${who}`}
                    confirmLabel={`Yes, disable ${who}`}
                    question={`Disable ${who}?`}
                    consequence={`${who} can no longer sign in, and their open sessions end now. Reviews, decisions and notes ${who} recorded stay, and the audit log keeps the name. You can enable the account again.`}
                    pending={pending}
                  />
                </form>
              </>
            )}
          </div>

          {self && <p className="text-caption text-ink-3">You cannot disable your own account or change your own role. Ask another administrator.</p>}

          {resetting && (
            <form action={dispatch} className="flex max-w-sm flex-col gap-3">
              <input type="hidden" name="do" value="reset" />
              <input type="hidden" name="userId" value={id} />
              <Field
                id={`pw-${id}`}
                name="password"
                label={`New password for ${who}`}
                type="password"
                autoComplete="new-password"
                help="At least 12 characters. Their open sessions end when you set it."
                required
              />
              <div className="flex gap-3">
                <Button variant="primary" size="sm" loading={pending}>
                  {pending ? "Setting…" : "Set password"}
                </Button>
                <Button size="sm" type="button" onClick={() => setResetting(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}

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
        </div>
      </Disclosure>
    </li>
  );
}
