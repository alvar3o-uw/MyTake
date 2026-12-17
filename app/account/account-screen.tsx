import { Suspense, use, type ReactNode } from "react";
import { SiteFooter, SitePage } from "@/app/_site/chrome";
import type { DemoStatus } from "@/app/_site/demo";
import { SignedInTop } from "@/app/library/signed-in-top";
import { Skeleton } from "@/components/ui/skeleton";
import type { AccountStats } from "@/lib/dal";
import { DEMO_ACCOUNT_LABEL } from "@/lib/demo-path";
import { AccountStatsView, StatsBoundary, StatsSkeleton, type EpisodeName } from "./account-stats";
import { ChangePasswordForm } from "./change-password-form";
import { DeleteAccountForm } from "./delete-account-form";
import "@/app/library/library.css";

type Demo = Promise<DemoStatus | null>;

/** A demo's address is a made-up one, so it reads "Demo account" (AC13). */
function Email({ email, demo }: { email: Promise<string>; demo?: Demo }) {
  const isDemo = demo ? use(demo) !== null : false;
  return <dd className="acct-value">{isDemo ? DEMO_ACCOUNT_LABEL : use(email)}</dd>;
}

function EmailSkeleton() {
  return (
    <dd className="acct-value" aria-busy="true">
      <Skeleton className="acct-skeleton" />
      <span className="sr-only">Loading your email</span>
    </dd>
  );
}

/** One of Account's two forms. In the demo it's greyed and off, the reason above it (AC13); while the session is
 *  still being read it waits locked. A disabled fieldset turns off every field and button inside, and none takes
 *  focus. */
function FormSection({ id, head, line, off, locked, children }: {
  id: "acct-password" | "acct-delete";
  head: string;
  line: string;
  off: boolean;
  locked: boolean;
  children: ReactNode;
}) {
  return (
    <section className={id} aria-labelledby={`${id}-head`}>
      <h2 id={`${id}-head`} className="acct-head">{head}</h2>
      {off && <p id={`${id}-off`} className="acct-unavailable">Not available in the demo</p>}
      <p className="acct-line">{line}</p>
      {off || locked ? (
        <fieldset className={off ? "acct-off" : "acct-locked"} disabled aria-labelledby={`${id}-head`}
          aria-describedby={off ? `${id}-off` : undefined}>
          {children}
        </fieldset>
      ) : children}
    </section>
  );
}

function AccountForms({ off, locked = false }: { off: boolean; locked?: boolean }) {
  return (
    <>
      <FormSection id="acct-password" head="Change Password" line="Signs you out on your other devices."
        off={off} locked={locked}>
        <ChangePasswordForm />
      </FormSection>
      <FormSection id="acct-delete" head="Delete Account"
        line="Deletes your account and all your entries. This can't be undone." off={off} locked={locked}>
        <DeleteAccountForm />
      </FormSection>
    </>
  );
}

function DemoAwareForms({ demo }: { demo: Demo }) {
  return <AccountForms off={use(demo) !== null} />;
}

/** The Account page (F3 AC10, F7): the signed-in top bar without the Add field, then Stats (F7 AC9–AC14), the
 *  account's email, Change Password and Delete Account (AC15's order). Each part streams in on its own: the stats
 *  wait for their read, the episode names inside them for TMDB, and nothing else waits for either. */
export function AccountScreen({ email, demo, stats, names }: {
  email: Promise<string>;
  /** The demo's status, or null for a real account (absent: a real account). */
  demo?: Demo;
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
            <Email email={email} demo={demo} />
          </Suspense>
        </dl>
        {demo ? (
          // Until the session says which it is, the forms wait locked: a demo is never offered them (AC13).
          <Suspense fallback={<AccountForms off={false} locked />}>
            <DemoAwareForms demo={demo} />
          </Suspense>
        ) : (
          <AccountForms off={false} />
        )}
      </main>
      <SiteFooter signedIn />
    </SitePage>
  );
}
