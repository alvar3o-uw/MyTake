import type { Metadata } from "next";
import { Fredoka, Nunito } from "next/font/google";
import { ShowSlideHost } from "./shows/slide";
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
    // The landing's head script adds its motion classes to <html> before React hydrates (app/page.tsx).
    <html lang="en" className={`dark ${fredoka.variable} ${nunito.variable}`} suppressHydrationWarning>
      <body>
        {children}
        {/* The show page's slide (DESIGN.md Motion): outlives the library it slides over. */}
        <ShowSlideHost />
      </body>
    </html>
  );
}
