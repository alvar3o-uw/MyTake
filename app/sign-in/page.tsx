import type { Metadata } from "next";
import { AuthForm } from "@/app/_site/auth-form";
import { SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";

export const metadata: Metadata = {
  title: "Sign in · MyTake",
};

// Signed-in visitors never see this page: proxy.ts sends them to /library.
export default function SignInPage() {
  return (
    <SitePage>
      <SiteHeader current="/sign-in" />
      <main className="auth">
        <h1 className="auth-title">Sign in to MyTake</h1>
        <AuthForm kind="sign-in" />
      </main>
      <SiteFooter />
    </SitePage>
  );
}
