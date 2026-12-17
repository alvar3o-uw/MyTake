import { Suspense, use } from "react";
import { SiteFooter, SitePage } from "@/app/_site/chrome";
import { SignedInTop } from "@/app/library/signed-in-top";
import { Skeleton } from "@/components/ui/skeleton";
import type { AccountStats } from "@/lib/dal";
import { AccountStatsView, StatsBoundary, StatsSkeleton, type EpisodeName } from "./account-stats";
import { ChangePasswordForm } from "./change-password-form";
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

/** The Account page (F3 AC10, F7): the signed-in top bar without the Add field, then Stats (F7 AC9–AC14), the
 *  account's email, Change Password and Delete Account (AC15's order). Each part streams in on its own: the stats
 *  wait for their read, the episode names inside them for TMDB, and nothing else waits for either. */
export function AccountScreen({ email, stats, names }: {
  email: Promise<string>;
  stats: Promise<AccountStats>;
  names: Promise<EpisodeName[]>;
}) {
  return (
    <SitePage>
      <SignedInTop here="/account" />
      <main className="acct">
        <h1 className="acct-title">Account</h1>
        <section className="acct-stats" aria-labelledby="acct-stats-head">
          <h2 id="acct-stats-head" className="acct-head">Stats</h2>
          <StatsBoundary>
            <Suspense fallback={<StatsSkeleton />}>
              <AccountStatsView stats={stats} names={names} />
            </Suspense>
          </StatsBoundary>
        </section>
        <dl className="acct-details">
          <dt className="auth-label">Email</dt>
          <Suspense fallback={<EmailSkeleton />}>
            <Email email={email} />
          </Suspense>
        </dl>
        <section className="acct-password" aria-labelledby="acct-password-head">
          <h2 id="acct-password-head" className="acct-head">Change Password</h2>
          <p className="acct-line">Signs you out on your other devices.</p>
          <ChangePasswordForm />
        </section>
        <section className="acct-delete" aria-labelledby="acct-delete-head">
          <h2 id="acct-delete-head" className="acct-head">Delete Account</h2>
          <p className="acct-line">Deletes your account and all your entries. This can&apos;t be undone.</p>
          <DeleteAccountForm />
        </section>
      </main>
      <SiteFooter signedIn />
    </SitePage>
  );
}
