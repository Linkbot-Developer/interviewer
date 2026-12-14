import { eq } from "drizzle-orm";
import { listUsers } from "@/app/dashboard/users/actions";
import { AddPerson } from "@/components/users/add-person";
import { RoleChip, UserRow, type PersonRow } from "@/components/users/user-row";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Sheet } from "@/components/ui/sheet";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { settings } from "@/lib/db/schema";

export const metadata = { title: "Users" };

const added = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

const BACK = { href: "/dashboard/settings", label: "Settings" } as const;

export default async function UsersPage() {
  const who = await requireRecruiter();

  // Saying "administrators only" is kinder than a not-found page and reveals nothing.
  if (who.role !== "admin") {
    return (
      <PageShell width="narrow">
        <PageHeader title="Administrators only" back={BACK} subtitle="Only administrators can manage who signs in. Ask an administrator to add or change people." />
      </PageShell>
    );
  }

  const db = await getDb();
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const { users, bootstrapAdmin } = await listUsers();
  const people: PersonRow[] = users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    disabled: u.disabledAt !== null,
    added: added.format(u.createdAt),
    self: who.userId === u.id || who.email === u.email,
  }));

  return (
    <PageShell width="reading">
      <PageHeader
        title="Users"
        back={BACK}
        subtitle={`People who can sign in to ${cfg?.agencyName ? `${cfg.agencyName}’s` : "the"} dashboard.`}
        action={<AddPerson />}
      />

      <Sheet labelledBy="people-heading">
        <h2 id="people-heading" className="sr-only">
          People
        </h2>
        {people.length === 0 && !bootstrapAdmin ? (
          <EmptyState title="No one has been added yet.">Use “Add person” to give someone access.</EmptyState>
        ) : (
          <ul className="ui-divide">
            {bootstrapAdmin && (
              <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-4">
                <div className="min-w-0">
                  <p className="text-body font-medium">
                    Bootstrap administrator
                    {who.userId === undefined && who.email === bootstrapAdmin && <span className="font-normal text-ink-2"> (you)</span>}
                  </p>
                  <p className="text-caption break-all text-ink-2">{bootstrapAdmin}</p>
                  <p className="text-caption text-ink-3">Sign-in set by the server configuration. Read-only here.</p>
                </div>
                <RoleChip role="admin" />
              </li>
            )}
            {people.map((p) => (
              <UserRow key={p.id} person={p} />
            ))}
          </ul>
        )}
      </Sheet>
    </PageShell>
  );
}
