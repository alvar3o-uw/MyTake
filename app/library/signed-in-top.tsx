import { LibraryBig, UserRound } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { DemoBar } from "@/app/_site/demo";
import { BackToLibrary } from "@/app/shows/slide";
import { cn } from "@/lib/utils";
import { SignOutButton } from "./sign-out-button";

const elsewhere = {
  "/library": { href: "/account", label: "Account", Icon: UserRound },
  "/account": { href: "/library", label: "Library", Icon: LibraryBig },
  "/shows": { href: "/account", label: "Account", Icon: UserRound },
};

/** The signed-in top bar: MyTake. to the library, the Add field when there is one (`children`), then the other
 *  signed-in page (Account on the library, Library on Account; "← Library" and Account on a show page) and Sign out.
 *  Without an Add field it stays one row. A demo account's banner sits above it (the layouts give its status). */
export function SignedInTop({ here, inert, children }: {
  here: keyof typeof elsewhere;
  inert?: boolean;
  children?: ReactNode;
}) {
  const { href, label, Icon } = elsewhere[here];
  return (
    <>
      <DemoBar inert={inert} />
      <header className="lib-top" inert={inert}>
        <div className={cn("lib-top-inner", !children && "lib-top-plain")}>
          <Link className="lib-brand" href="/library" aria-label="MyTake, library">
            <span>My<span className="lib-brand-take">Take.</span></span>
          </Link>
          {children}
          <nav className={cn("lib-actions", here === "/shows" && "lib-actions-3")} aria-label="Account">
            {here === "/shows" && <BackToLibrary />}
            <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }))} href={href}>
              <Icon aria-hidden="true" />
              <span className="lib-action-label">{label}</span>
            </Link>
            <SignOutButton className="lib-signout" />
          </nav>
        </div>
      </header>
    </>
  );
}
