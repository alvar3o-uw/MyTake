import { CircleCheck } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "./site.css";

type AccountPage = "/sign-in" | "/sign-up";

/** The page frame: top bar, main and footer, the footer at the bottom of the window on short pages. */
export function SitePage({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("site-page", className)}>{children}</div>;
}

/** A quiet notice that something finished ("Password changed…", "Your account was deleted."): a tinted well with a
 *  check, announced as a status, never in the error colour. */
export function Notice({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p role="status" className={cn("site-notice", className)}>
      <CircleCheck aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

function Wordmark({ href, label }: { href: string; label: string }) {
  return (
    <Link className="site-brand" href={href} aria-label={label}>
      <span>My<span className="site-brand-take">Take.</span></span>
    </Link>
  );
}

/** The signed-out top bar (landing, sign-up, sign-in, About): MyTake. home, then Sign in and Sign up, minus the
 *  page you're on. `bare` keeps only MyTake. home, for pages that don't know who's signed in (not found). */
export function SiteHeader({ current, bare }: { current?: AccountPage; bare?: boolean }) {
  return (
    <header className="site-top">
      <div className="site-wrap site-top-inner">
        <Wordmark href="/" label="MyTake, home" />
        {!bare && <nav className="site-actions" aria-label="Account">
          {current !== "/sign-in" && (
            <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }), "hover:text-foreground")} href="/sign-in">
              Sign In
            </Link>
          )}
          {current !== "/sign-up" && <Link className={buttonVariants({ size: "sm" })} href="/sign-up">Sign Up</Link>}
        </nav>}
      </div>
    </header>
  );
}

/** Every page's footer: MyTake. and About (where TMDB's logo and notice live), plus Sign in and Sign up on the
 *  signed-out pages. The page says which it is; nothing here reads the session. */
export function SiteFooter({ signedIn = false, inert }: { signedIn?: boolean; inert?: boolean }) {
  return (
    <footer className="site-foot" inert={inert}>
      <div className="site-wrap site-foot-inner">
        {signedIn ? <Wordmark href="/library" label="MyTake, library" /> : <Wordmark href="/" label="MyTake, home" />}
        <nav className="site-foot-nav" aria-label="Footer">
          <Link href="/about">About</Link>
          {!signedIn && (
            <>
              <Link href="/sign-in">Sign In</Link>
              <Link href="/sign-up">Sign Up</Link>
            </>
          )}
        </nav>
      </div>
    </footer>
  );
}
