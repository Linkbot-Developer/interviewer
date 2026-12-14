import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Instrument_Serif, Plus_Jakarta_Sans, Work_Sans } from "next/font/google";
import "./globals.css";

// The three Linkbot faces, self-hosted by next/font, set up as in linkbot-redesign/src/lib/fonts.ts. globals.css reads
// them through --font-ui (body), --font-display (headings) and --font-serif (rare editorial lines).
const display = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["500", "600", "700", "800"], variable: "--font-display", display: "swap" });
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-serif", display: "swap" });
const ui = Work_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-ui", display: "swap" });
const fontVars = `${display.variable} ${serif.variable} ${ui.variable}`;

export const metadata: Metadata = {
  title: { default: "Interviewer", template: "%s · Interviewer" },
  description: "AI-led interviews with human decisions.",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/favicon.png", apple: "/brand/favicon.png" },
};

// The paper ground, so the browser chrome on a phone matches the page.
export const viewport: Viewport = { themeColor: "#f3eee3" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the request makes every page render per request, which the
  // per-request CSP nonce set in proxy.ts requires.
  await headers();
  return (
    <html lang="en" className={fontVars}>
      <body>{children}</body>
    </html>
  );
}
