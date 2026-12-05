import type { Metadata } from "next";
import { SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata: Metadata = {
  title: "Reset your password · MyTake",
};

// Open to everyone, signed in or not (proxy.ts doesn't look at it).
export default function ForgotPasswordPage() {
  return (
    <SitePage>
      <SiteHeader />
      <main className="auth">
        <h1 className="auth-title">Reset your password</h1>
        <ForgotPasswordForm />
      </main>
      <SiteFooter />
    </SitePage>
  );
}
