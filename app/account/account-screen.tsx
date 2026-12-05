import { Suspense, use } from "react";
import { SiteFooter, SitePage } from "@/app/_site/chrome";
import { SignedInTop } from "@/app/library/signed-in-top";
import { Skeleton } from "@/components/ui/skeleton";
import { DeleteAccountForm } from "./delete-account-form";
import "@/app/library/library.css";

function Email({ email }: { email: Promise<string> }) {
  return <dd className="acct-value">{use(email)}</dd>;
}

function EmailSkeleton() {
  return (
    <dd className="acct-value" aria-busy="true">
      <Skeleton className="acct-skeleton" />
      <span className="sr-only">Loading your email</span>
    </dd>
  );
}

/** The Account page (F3 AC10): the signed-in top bar without the Add field, the account's email, and Delete account,
 *  where the password is the confirmation. */
export function AccountScreen({ email }: { email: Promise<string> }) {
  return (
    <SitePage>
      <SignedInTop here="/account" />
      <main className="acct">
        <h1 className="acct-title">Account</h1>
        <dl className="acct-details">
          <dt className="auth-label">Email</dt>
          <Suspense fallback={<EmailSkeleton />}>
            <Email email={email} />
          </Suspense>
        </dl>
        <section className="acct-delete" aria-labelledby="acct-delete-head">
          <h2 id="acct-delete-head" className="acct-head">Delete account</h2>
          <p className="acct-line">Deletes your account and all your entries. This can&apos;t be undone.</p>
          <DeleteAccountForm />
        </section>
      </main>
      <SiteFooter signedIn />
    </SitePage>
  );
}
