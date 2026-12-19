import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Page Not Found · MyTake",
};

// Any address MyTake has no page for, and a show that isn't in your library (proxy.ts). It reads no session, so the
// way on is the library: signed out, that leads to sign-in.
export default function NotFound() {
  return (
    <SitePage>
      <SiteHeader bare />
      <main className="about">
        <h1 className="about-title">Page Not Found</h1>
        <p className="about-lede">This page doesn&apos;t exist, or it isn&apos;t in your library.</p>
        <Link className={buttonVariants({ className: "site-missing-go" })} href="/library">Go to Your Library</Link>
      </main>
      {/* Only About: Sign In and Sign Up would be wrong for someone signed in. */}
      <SiteFooter signedIn />
    </SitePage>
  );
}
