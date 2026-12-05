import type { Metadata } from "next";
import { Suspense, use } from "react";
import { AuthForm } from "@/app/_site/auth-form";
import { Notice, SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";

export const metadata: Metadata = {
  title: "Sign in · MyTake",
};

type Search = Promise<{ reset?: string | string[] }>;

/** After a password reset (/sign-in?reset=done, F3 AC7). */
function ResetDone({ searchParams }: { searchParams: Search }) {
  const { reset } = use(searchParams);
  return reset === "done" ? <Notice className="auth-notice">Password changed. Sign in with your new password.</Notice> : null;
}

// Signed-in visitors never see this page: proxy.ts sends them to /library.
export default function SignInPage({ searchParams }: { searchParams?: Search }) {
  return (
    <SitePage>
      <SiteHeader current="/sign-in" />
      <main className="auth">
        <h1 className="auth-title">Sign in to MyTake</h1>
        {searchParams && (
          <Suspense fallback={null}>
            <ResetDone searchParams={searchParams} />
          </Suspense>
        )}
        <AuthForm kind="sign-in" />
      </main>
      <SiteFooter />
    </SitePage>
  );
}
