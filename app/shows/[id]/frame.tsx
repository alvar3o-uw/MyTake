import type { ReactNode } from "react";
import { SiteFooter, SitePage } from "@/app/_site/chrome";
import { SignedInTop } from "@/app/library/signed-in-top";
import "@/app/library/library.css";
import "./show.css";

/** The show page's frame: the signed-in top bar ("← Library", Account, Sign out), the page and the footer. */
export function ShowFrame({ children }: { children: ReactNode }) {
  return (
    <SitePage>
      <SignedInTop here="/shows" />
      <main className="show-area">{children}</main>
      <SiteFooter signedIn />
    </SitePage>
  );
}
