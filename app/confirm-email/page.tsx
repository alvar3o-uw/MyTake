import type { Metadata } from "next";
import { Suspense } from "react";
import { SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";
import { getSignedInEmail } from "@/lib/dal";
import { DEMO_ACCOUNT_LABEL, isDemoEmail } from "@/lib/demo-path";
import { ConfirmEmailForm } from "./confirm-email-form";

export const metadata: Metadata = {
  title: "Confirm Your Email · MyTake",
};

/** Who is signed in, as the notice names them: a demo by its label, never its made-up address (kept on the server). */
async function signedInAs() {
  const email = await getSignedInEmail();
  return email && isDemoEmail(email) ? DEMO_ACCOUNT_LABEL : email;
}

// The confirm email's link lands here with the token in its fragment. next.config.ts answers with no-referrer and
// no-store (F3b AC5); nothing on this page comes from TMDB or any other site. Open signed in or out (proxy.ts doesn't
// look at it): the server reads who is signed in, so the browser sends nothing before the click.
export default function ConfirmEmailPage() {
  return (
    <SitePage>
      <SiteHeader />
      <main className="auth">
        <h1 className="auth-title">Confirm Your Email</h1>
        <Suspense fallback={null}>
          <ConfirmEmailForm signedInAs={signedInAs()} />
        </Suspense>
      </main>
      <SiteFooter />
    </SitePage>
  );
}
