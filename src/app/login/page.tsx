import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { Note } from "@/components/ui/note";
import { Sheet } from "@/components/ui/sheet";
import { accentStyle, DEFAULT_ACCENT } from "@/components/ui/accent";
import { getRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { settings } from "@/lib/db/schema";
import { capabilities } from "@/lib/env";

export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  if (await getRecruiter()) redirect("/dashboard");
  const configured = capabilities().authConfigured;
  const db = await getDb();
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  return (
    <main id="content" style={accentStyle(cfg?.accentColor ?? DEFAULT_ACCENT)} className="grid min-h-dvh place-items-center px-6 py-8">
      <div className="w-full max-w-sm">
        {/* One thing to do: the agency, the title, two fields, one button. */}
        <div className="flex justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={cfg?.logo ?? "/brand/logo-navy.webp"} alt={cfg?.agencyName ?? "Linkbot"} width={cfg?.logo ? 120 : 84} height={28} className="h-7 w-auto max-w-[120px] object-contain" />
        </div>
        <h1 className="text-title2 mt-2 mb-6 text-center">Sign in</h1>
        <Sheet>
          {!configured && (
            <div className="mb-4">
              <Note tier="attention">
                Login is not configured. Set <code>RECRUITER_EMAIL</code>, <code>RECRUITER_PASSWORD_HASH</code> and{" "}
                <code>SESSION_SECRET</code> in <code>.env.local</code>, then restart. See the README.
              </Note>
            </div>
          )}
          <LoginForm />
        </Sheet>
        <p className="text-caption mt-6 text-center text-ink-3">Candidates do not sign in. Use the private link you were sent.</p>
      </div>
    </main>
  );
}
