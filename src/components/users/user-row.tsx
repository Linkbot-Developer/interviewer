"use client";

import { useActionState, useState, type ReactNode } from "react";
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
import { Disclosure } from "@/components/ui/sheet";
import { StatusChip } from "@/components/ui/status-chip";
import { ActionResult } from "./action-result";

type Role = "admin" | "recruiter";

export type PersonRow = {
  id: string;
  name: string;
  email: string;
  role: Role;
  disabled: boolean;
  added: string;
  self: boolean;
};

const ACTIONS = {
  disable: disableUser,
  enable: enableUser,
  reset: resetUserPassword,
  role: changeUserRole,
} as const;

type Act = keyof typeof ACTIONS;

export function RoleChip({ role }: { role: Role }) {
  return (
    <span className="ui-chip">
      <Icon name={role === "admin" ? "shield" : "user"} size={14} />
      {role === "admin" ? "Administrator" : "Recruiter"}
    </span>
  );
}

function ActionForm({
  act,
  userId,
  dispatch,
  className,
  children,
}: {
  act: Act;
  userId: string;
  dispatch: (formData: FormData) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <form action={dispatch} className={className}>
      <input type="hidden" name="do" value={act} />
      <input type="hidden" name="userId" value={userId} />
      {children}
    </form>
  );
}

export function UserRow({ person }: { person: PersonRow }) {
  const { id, name, email, role, disabled, added, self } = person;
  const [resetting, setResetting] = useState(false);
  const [state, dispatch, pending] = useActionState<UserActionResult | null, FormData>(async (_prev, formData) => {
    const act = formData.get("do");
    if (typeof act !== "string" || !Object.hasOwn(ACTIONS, act)) return { ok: false, error: "That action is not available." };
    const result = await ACTIONS[act as Act](null, formData);
    if (act === "reset" && result.ok) setResetting(false);
    return result;
  }, null);

  const other: Role = role === "admin" ? "recruiter" : "admin";
  const otherWithArticle = other === "admin" ? "an administrator" : "a recruiter";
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
              <ActionForm act="enable" userId={id} dispatch={dispatch}>
                <Button size="sm" aria-label={`Enable ${who}`} disabled={pending}>
                  Enable
                </Button>
              </ActionForm>
            )}

            {!self && !disabled && (
              <>
                <ActionForm act="role" userId={id} dispatch={dispatch}>
                  <input type="hidden" name="role" value={other} />
                  <ConfirmAction
                    tone="default"
                    label={`Make ${who} ${otherWithArticle}`}
                    confirmLabel={`Yes, make ${who} ${otherWithArticle}`}
                    question={`Make ${who} ${otherWithArticle}?`}
                    consequence={
                      other === "admin"
                        ? "Administrators can add people, reset passwords, change roles and disable accounts."
                        : `${who} can no longer manage people. Their reviews, decisions and notes stay.`
                    }
                    pending={pending}
                  />
                </ActionForm>
                <ActionForm act="disable" userId={id} dispatch={dispatch}>
                  <ConfirmAction
                    label={`Disable ${who}`}
                    confirmLabel={`Yes, disable ${who}`}
                    question={`Disable ${who}?`}
                    consequence={`${who} can no longer sign in, and their open sessions end now. Reviews, decisions and notes ${who} recorded stay, and the audit log keeps the name. You can enable the account again.`}
                    pending={pending}
                  />
                </ActionForm>
              </>
            )}
          </div>

          {self && <p className="text-caption text-ink-3">You cannot disable your own account or change your own role. Ask another administrator.</p>}

          {resetting && (
            <ActionForm act="reset" userId={id} dispatch={dispatch} className="flex max-w-sm flex-col gap-3">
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
            </ActionForm>
          )}

          <ActionResult state={state} />
        </div>
      </Disclosure>
    </li>
  );
}
