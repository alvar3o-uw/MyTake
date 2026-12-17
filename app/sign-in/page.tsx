import type { Metadata } from "next";
import { Suspense, use } from "react";
import { AuthForm } from "@/app/_site/auth-form";
import { Notice, SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";
import { demoSwitch } from "@/app/_site/demo-switch";

export const metadata: Metadata = {
  title: "Sign In · MyTake",
};

type Search = Promise<{ reset?: string | string[]; verified?: string | string[] }>;

/** After a password reset (/sign-in?reset=done, F3 AC7), or a link whose email was already confirmed
 *  (/sign-in?verified=1, F3b AC6). */
function Arrived({ searchParams }: { searchParams: Search }) {
  const { reset, verified } = use(searchParams);
  const notice = reset === "done" ? "Password changed. Sign in with your new password."
    : verified === "1" ? "Email confirmed. Sign in." : null;
  return notice && <Notice className="auth-notice">{notice}</Notice>;
}

// Signed-in visitors never see this page: proxy.ts sends them to /library.
export default function SignInPage({ searchParams }: { searchParams?: Search }) {
  return (
    <SitePage>
      <SiteHeader current="/sign-in" />
      <main className="auth">
        <h1 className="auth-title">Sign In to MyTake</h1>
        {searchParams && (
          <Suspense fallback={null}>
            <Arrived searchParams={searchParams} />
          </Suspense>
        )}
        <AuthForm kind="sign-in" demo={searchParams && demoSwitch(searchParams)} />
      </main>
      <SiteFooter />
    </SitePage>
  );
}
