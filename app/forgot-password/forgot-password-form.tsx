"use client";

import Link from "next/link";
import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { emailProblem, Field, Submit, TOO_MANY } from "@/app/_site/form-parts";
import { spinnerGone } from "@/app/library/hooks";
import { requestPasswordReset } from "@/lib/auth-client";

/** What a refusal says. Its status is 0 when the server couldn't be reached. */
const refusal = (status: number) =>
  status === 429 ? TOO_MANY
    : status === 503 ? "Reset is unavailable right now. Try again later." // production without mail settings (AC9)
      : "Couldn't send the link. Check your connection and try again.";

/** Ask for a reset link (F3 AC2): the email checked before sending, busy with the label kept and the field locked,
 *  then the same "Check your email" whether or not an account uses that address. */
export function ForgotPasswordForm() {
  const id = useId();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string>();
  const [alert, setAlert] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const sentRef = useRef<HTMLDivElement>(null);

  // A flagged email clears its error as soon as it's an address; a new problem waits for a submit.
  function edit(value: string) {
    setEmail(value);
    if (error && !emailProblem(value)) setError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const problem = emailProblem(email);
    if (problem) {
      flushSync(() => {
        setError(problem);
        setAlert(undefined);
      });
      emailRef.current?.focus();
      return;
    }

    const address = email.trim();
    setAlert(undefined);
    setBusy(true);
    const since = Date.now();
    let status = 0;
    try {
      const { error: refused } = await requestPasswordReset({ email: address });
      if (!refused) {
        await spinnerGone(since); // "Check your email" replaces the form, spinner and all
        flushSync(() => {
          setBusy(false);
          setSentTo(address);
        });
        sentRef.current?.focus();
        return;
      }
      status = refused.status;
    } catch {
      // No answer from the server: status 0.
    }
    flushSync(() => {
      setBusy(false);
      setAlert(refusal(status));
    });
    alertRef.current?.focus();
  }

  return (
    <>
      {sentTo === null ? (
        <>
          <p className="auth-lede">Enter your account&apos;s email and we&apos;ll send you a link to set a new password.</p>
          <form className="auth-form" method="post" onSubmit={submit} noValidate>
            <Field
              ref={emailRef}
              id={`${id}-email`}
              label="Email"
              error={error}
              name="email"
              type="email"
              autoComplete="email"
              spellCheck={false}
              value={email}
              readOnly={busy}
              onChange={(event) => edit(event.target.value)}
            />
            {alert && <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert">{alert}</p>}
            <Submit busy={busy}>Send reset link</Submit>
          </form>
        </>
      ) : (
        // The same words for every address (AC2): nothing here says whether an account uses it.
        <div ref={sentRef} tabIndex={-1} className="auth-form auth-done">
          <h2 className="auth-done-head">Check your email</h2>
          <p className="auth-done-line">
            If an account uses <span className="auth-done-email">{sentTo}</span>, we&apos;ve sent a link to set a new
            password. It works for 1 hour. Check your spam folder too.
          </p>
        </div>
      )}
      <p className="site-switch">
        Remembered it? <Link className="site-link" href="/sign-in">Sign in</Link>
      </p>
    </>
  );
}
