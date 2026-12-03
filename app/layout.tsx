import type { Metadata } from "next";
import { Fredoka, Nunito } from "next/font/google";
import "./globals.css";

// Fredoka for display (wordmark, heads, titles, scores), Nunito for everything else (DESIGN.md "Fonts").
const fredoka = Fredoka({
  subsets: ["latin", "latin-ext"],
  weight: ["500", "600"],
  display: "swap",
  variable: "--font-fredoka",
});
const nunito = Nunito({
  subsets: ["latin", "latin-ext"],
  weight: ["600", "700", "800"],
  display: "swap",
  variable: "--font-nunito",
});

export const metadata: Metadata = {
  title: "MyTake",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`dark ${fredoka.variable} ${nunito.variable}`}>
      <body>{children}</body>
    </html>
  );
}
