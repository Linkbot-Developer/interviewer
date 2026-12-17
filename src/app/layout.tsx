import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Instrument_Serif, Plus_Jakarta_Sans, Work_Sans } from "next/font/google";
import "./globals.css";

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

export const viewport: Viewport = { themeColor: "#f3eee3" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers();
  return (
    <html lang="en" className={fontVars}>
      <body>{children}</body>
    </html>
  );
}
