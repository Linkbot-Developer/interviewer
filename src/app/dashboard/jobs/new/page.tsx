import { NewJobForm } from "@/components/new-job-form";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Sheet } from "@/components/ui/sheet";
import { requireRecruiter } from "@/lib/auth";

export const metadata = { title: "New job" };

export default async function NewJobPage() {
  await requireRecruiter();
  return (
    <PageShell width="narrow">
      <PageHeader title="New job" back={{ href: "/dashboard", label: "Dashboard" }} />
      <Sheet>
        <NewJobForm />
      </Sheet>
    </PageShell>
  );
}
