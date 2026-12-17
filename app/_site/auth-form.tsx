"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { spinnerGone } from "@/app/library/hooks";
import { signIn, signUp } from "@/lib/auth-client";
import { DemoLockProvider, DemoTry } from "./demo";
import { emailProblem, Field, MIN_PASSWORD, NOT_AN_EMAIL, Submit, TOO_MANY } from "./form-parts";

type Refusal = { status: number; code?: string };
type Send = (body: { email: string; password: string }) => Promise<{ error: Refusal | null }>;
type FieldName = "email" | "password";
type Errors = { [field in FieldName]?: string } & { form?: string };

/** What each form says and sends. A refusal's status is 0 when the server couldn't be reached; `address` is the
 *  trimmed email that was sent. */
const forms = {
  "sign-up": {
    submit: "Sign Up",
    autoComplete: "new-password",
    hint: "At least 8 characters",
    forgot: false,
    checkEmail: true, // a 200 is "Check Your Email", the same for new and existing emails (F3b AC1, AC2)
    send: signUp as Send,
    passwordProblem: (password: string) => password.length < MIN_PASSWORD ? "Use at least 8 characters" : undefined,
    // Better Auth's input codes land on their fields (F3b AC3).
    refusal: ({ status, code }: Refusal): Errors =>
      status === 400 && code === "INVALID_EMAIL" ? { email: NOT_AN_EMAIL }
        : status === 400 && code === "PASSWORD_TOO_SHORT" ? { password: "Use at least 8 characters" }
          : status === 400 && code === "PASSWORD_TOO_LONG" ? { password: "Use at most 128 characters" }
            : status === 429 ? { form: TOO_MANY }
              // Production without mail settings (F3b AC13).
              : status === 503 ? { form: "Sign-up is unavailable right now. Try again later." }
                : { form: "Couldn't sign you up. Check your connection and try again." },
    switchTo: { question: "Have an account?", label: "Sign In", href: "/sign-in" },
  },
  "sign-in": {
    submit: "Sign In",
    autoComplete: "current-password",
    hint: null,
    forgot: true, // "Forgot password?" on the Password label's row (F3 AC1)
    checkEmail: false,
    send: signIn as Send,
    passwordProblem: (password: string) => password ? undefined : "Enter your password",
    // A wrong password and an unknown email read the same (AC3). An unconfirmed account with the right password
    // has just been sent a fresh link (F3b AC4).
    refusal: ({ status, code }: Refusal, address: string): Errors => ({
      form: status === 401 ? "Email or password is wrong"
        : status === 403 && code === "EMAIL_NOT_VERIFIED"
          ? `Confirm your email first. We've sent a new link to ${address}. It works for 1 hour.`
          : status === 429 ? TOO_MANY : "Couldn't sign you in. Check your connection and try again.",
    }),
    switchTo: { question: "New to MyTake?", label: "Sign Up", href: "/sign-up" },
  },
};

/** Sign-up or sign-in through Better Auth's client (its rate limit applies): checks before sending, busy with the
 *  label kept and the fields locked, the input kept on an error with focus on the fix, then "Check Your Email"
 *  (sign-up) or the library (sign-in). With `demo` (sign-in, the server's switch), Try the Demo sits under the switch
 *  line; each locks while the other runs. */
export function AuthForm({ kind, demo }: { kind: keyof typeof forms; demo?: Promise<boolean> }) {
  const form = forms[kind];
  const id = useId();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const sentRef = useRef<HTMLDivElement>(null);

  const problemIn = (field: FieldName, value: string) =>
    field === "email" ? emailProblem(value) : form.passwordProblem(value);

  // A flagged field clears its error (and aria-invalid) as soon as it's corrected; a new problem waits for a submit.
  function edit(field: FieldName, value: string) {
    (field === "email" ? setEmail : setPassword)(value);
    if (errors[field] && !problemIn(field, value)) setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || demoBusy) return;
    const address = email.trim();
    const problems: Errors = { email: problemIn("email", email), password: problemIn("password", password) };
    if (problems.email || problems.password) {
      flushSync(() => setErrors(problems));
      (problems.email ? emailRef : passwordRef).current?.focus();
      return;
    }

    setErrors({});
    setBusy(true);
    const since = Date.now();
    let refused: Refusal = { status: 0 };
    try {
      const { error } = await form.send({ email: address, password });
      if (!error) {
        if (!form.checkEmail) {
          router.replace("/library"); // stays busy until the library opens
          return;
        }
        await spinnerGone(since); // "Check Your Email" replaces the form, spinner and all
        flushSync(() => {
          setBusy(false);
          setSentTo(address);
        });
        sentRef.current?.focus();
        return;
      }
      refused = error;
    } catch {
      // No answer from the server: status 0.
    }
    const found = form.refusal(refused, address);
    flushSync(() => {
      setBusy(false);
      setErrors(found);
    });
    (found.email ? emailRef : found.password ? passwordRef : alertRef).current?.focus();
  }

  return (
    <>
      {sentTo !== null ? (
        // The same words for new and existing emails (F3b AC2): nothing here says whether an account uses it.
        <div ref={sentRef} tabIndex={-1} className="auth-form auth-done">
          <h2 className="auth-done-head">Check Your Email</h2>
          <p className="auth-done-line">
            We&apos;ve sent an email to <span className="auth-done-email">{sentTo}</span>. Open the link in it to finish
            signing up. It works for 1 hour. Check your spam folder too.
          </p>
        </div>
      ) : (
        // method="post": a submit before the page's JavaScript runs never puts the password in the URL.
        <form className="auth-form" method="post" onSubmit={submit} noValidate>
          <Field
            ref={emailRef}
            id={`${id}-email`}
            label="Email"
            error={errors.email}
            name="email"
            type="email"
            autoComplete="email"
            spellCheck={false}
            value={email}
            readOnly={busy || demoBusy}
            onChange={(event) => edit("email", event.target.value)}
          />
          <Field
            ref={passwordRef}
            id={`${id}-password`}
            label="Password"
            hint={form.hint}
            error={errors.password}
            aside={form.forgot && <Link className="site-link auth-forgot" href="/forgot-password">Forgot Password?</Link>}
            name="password"
            type="password"
            autoComplete={form.autoComplete}
            value={password}
            readOnly={busy || demoBusy}
            onChange={(event) => edit("password", event.target.value)}
          />

          {errors.form && <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert">{errors.form}</p>}
          <Submit busy={busy} locked={demoBusy}>{form.submit}</Submit>
        </form>
      )}
      <p className="site-switch">
        {form.switchTo.question} <Link className="site-link" href={form.switchTo.href}>{form.switchTo.label}</Link>
      </p>
      <DemoLockProvider locked={busy} onBusy={setDemoBusy}>
        <DemoTry enabled={demo} />
      </DemoLockProvider>
    </>
  );
}
