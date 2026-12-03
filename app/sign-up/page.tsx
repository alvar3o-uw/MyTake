import type { Metadata } from "next";
import { AuthForm } from "@/app/_site/auth-form";
import { SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";

export const metadata: Metadata = {
  title: "Sign up · MyTake",
};

// Signed-in visitors never see this page: proxy.ts sends them to /library.
export default function SignUpPage() {
  return (
    <SitePage>
      <SiteHeader current="/sign-up" />
      <main className="auth">
        <h1 className="auth-title">Sign up for MyTake</h1>
        <AuthForm kind="sign-up" />
      </main>
      <SiteFooter />
    </SitePage>
  );
}
