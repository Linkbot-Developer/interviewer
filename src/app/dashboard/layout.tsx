import Link from "next/link";
import { eq } from "drizzle-orm";
import { logout } from "@/app/login/actions";
import { MainNav } from "@/components/shell/main-nav";
import { SetupNotes } from "@/components/shell/setup-notes";
import { setupInput } from "@/components/shell/setup-input";
import { Button } from "@/components/ui/button";
import { accentStyle, DEFAULT_ACCENT } from "@/components/ui/accent";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { settings } from "@/lib/db/schema";

// The shell is one calm translucent bar: the agency, three words, Sign out. Nothing else. Setup problems are one
// quiet line under it ("Setup needed (n)"), with the list in Settings.
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const who = await requireRecruiter();
  const db = await getDb();
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const accent = cfg?.accentColor ?? DEFAULT_ACCENT;
  const agency = cfg?.agencyName ?? "Linkbot";
  const account = who.name ? `${who.name} (${who.email})` : who.email;

  return (
    <div
      style={accentStyle(accent)}
      className="ui-app min-h-dvh"
    >
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-surface focus:px-4 focus:py-3 focus:shadow-[0_8px_30px_rgb(0_0_0/0.12)]"
      >
        Skip to content
      </a>
      <header className="ui-bar">
        <div className="ui-gutter flex w-full flex-wrap items-center gap-x-6 py-1">
          <Link href="/dashboard" className="text-callout flex min-h-11 items-center font-semibold">
            {/* The uploaded logo, else the Linkbot wordmark (navy, for the paper ground); the alt text is the agency name. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={cfg?.logo ?? "/brand/logo-navy.webp"} alt={agency} width={cfg?.logo ? 120 : 84} height={28} className="h-7 w-auto max-w-[120px] object-contain" />
          </Link>
          <MainNav />
          <form action={logout} className="ml-auto">
            <Button variant="quiet" size="sm" title={account}>
              Sign out<span className="sr-only"> {account}</span>
            </Button>
          </form>
        </div>
      </header>
      <div className="ui-gutter w-full empty:hidden">
        <SetupNotes {...setupInput(cfg?.privacyContact)} />
      </div>
      {/* The layout pads the page, so a PageShell inside it adds none (--shell-pad). */}
      <main id="content" style={{ "--shell-pad": "0px" } as React.CSSProperties} className="ui-gutter w-full pt-6 pb-24 has-[.ui-actionbar]:pb-0">
        {children}
      </main>
    </div>
  );
}
