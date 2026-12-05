import type { Metadata } from "next";
import { SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";
import { ResetPasswordForm } from "./reset-password-form";

export const metadata: Metadata = {
  title: "Set a new password · MyTake",
};

// The reset email's link lands here with the token in its fragment. next.config.ts answers with no-referrer and
// no-store (AC5); nothing on this page comes from TMDB or any other site.
export default function ResetPasswordPage() {
  return (
    <SitePage>
      <SiteHeader />
      <main className="auth">
        <h1 className="auth-title">Set a new password</h1>
        <ResetPasswordForm />
      </main>
      <SiteFooter />
    </SitePage>
  );
}
