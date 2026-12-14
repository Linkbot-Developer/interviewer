import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Interviewer", template: "%s · Interviewer" },
  description: "AI-led interviews with human decisions.",
  robots: { index: false, follow: false },
};

// The desk colour, so the browser chrome on a phone matches the page.
export const viewport: Viewport = { themeColor: "#e9ecef" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the request makes every page render per request, which the
  // per-request CSP nonce set in proxy.ts requires.
  await headers();
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
