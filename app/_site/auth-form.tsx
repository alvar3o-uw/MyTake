"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useDelayedFlag } from "@/app/library/hooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { signIn, signUp } from "@/lib/auth-client";

type Send = (body: { email: string; password: string }) => Promise<{ error: { status: number } | null }>;
type Field = "email" | "password";
type Errors = { [field in Field]?: string } & { form?: ReactNode };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const emailProblem = (email: string) => EMAIL.test(email.trim()) ? undefined : "Enter an email like name@example.com";
const TOO_MANY = "Too many attempts. Wait a few seconds and try again.";
const MIN_PASSWORD = 8; // Better Auth's minimum (AC2)

/** What each form says and sends. A refusal's status is 0 when the server couldn't be reached. */
const forms = {
  "sign-up": {
    submit: "Sign up",
    autoComplete: "new-password",
    hint: "At least 8 characters",
    send: signUp as Send,
    passwordProblem: (password: string) => password.length < MIN_PASSWORD ? "Use at least 8 characters" : undefined,
    refusal: (status: number): ReactNode =>
      status === 422 ? (
        <>An account with this email already exists. <Link className="site-link" href="/sign-in">Sign in</Link></>
      ) : status === 429 ? TOO_MANY : "Couldn't sign you up. Check your connection and try again.",
    switchTo: { question: "Have an account?", label: "Sign in", href: "/sign-in" },
  },
  "sign-in": {
    submit: "Sign in",
    autoComplete: "current-password",
    hint: null,
    send: signIn as Send,
    passwordProblem: (password: string) => password ? undefined : "Enter your password",
    // A wrong password and an unknown email read the same (AC3).
    refusal: (status: number): ReactNode =>
      status === 401 ? "Email or password is wrong"
        : status === 429 ? TOO_MANY : "Couldn't sign you in. Check your connection and try again.",
    switchTo: { question: "New to MyTake?", label: "Sign up", href: "/sign-up" },
  },
};

/** Sign-up or sign-in through Better Auth's client (its rate limit applies): checks before sending, busy with the
 *  label kept and the fields locked, the input kept on an error with focus on the fix, then the library. */
export function AuthForm({ kind }: { kind: keyof typeof forms }) {
  const form = forms[kind];
  const id = useId();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const showSpinner = useDelayedFlag(busy);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);

  const problemIn = (field: Field, value: string) =>
    field === "email" ? emailProblem(value) : form.passwordProblem(value);

  // A flagged field clears its error (and aria-invalid) as soon as it's corrected; a new problem waits for a submit.
  function edit(field: Field, value: string) {
    (field === "email" ? setEmail : setPassword)(value);
    if (errors[field] && !problemIn(field, value)) setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    const problems: Errors = { email: problemIn("email", email), password: problemIn("password", password) };
    if (problems.email || problems.password) {
      flushSync(() => setErrors(problems));
      (problems.email ? emailRef : passwordRef).current?.focus();
      return;
    }

    setErrors({});
    setBusy(true);
    let status = 0;
    try {
      const { error } = await form.send({ email: address, password });
      if (!error) {
        router.replace("/library"); // stays busy until the library opens
        return;
      }
      status = error.status;
    } catch {
      // No answer from the server: status 0.
    }
    flushSync(() => {
      setBusy(false);
      setErrors({ form: form.refusal(status) });
    });
    alertRef.current?.focus();
  }

  const emailError = `${id}-email-error`;
  const passwordHint = `${id}-password-hint`;
  const passwordError = `${id}-password-error`;
  // While the password has an error, the error replaces its hint (and is what the field describes).
  const showHint = Boolean(form.hint) && !errors.password;
  const passwordDescription = errors.password ? passwordError : showHint ? passwordHint : undefined;

  return (
    <>
      {/* method="post": a submit before the page's JavaScript runs never puts the password in the URL. */}
      <form className="auth-form" method="post" onSubmit={submit} noValidate>
        <div className="auth-field">
          <Label htmlFor={`${id}-email`} className="auth-label">Email</Label>
          <Input
            ref={emailRef}
            id={`${id}-email`}
            name="email"
            type="email"
            autoComplete="email"
            spellCheck={false}
            value={email}
            readOnly={busy}
            onChange={(event) => edit("email", event.target.value)}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? emailError : undefined}
          />
          {errors.email && <p id={emailError} role="alert" className="auth-field-error">{errors.email}</p>}
        </div>

        <div className="auth-field">
          <Label htmlFor={`${id}-password`} className="auth-label">Password</Label>
          <Input
            ref={passwordRef}
            id={`${id}-password`}
            name="password"
            type="password"
            autoComplete={form.autoComplete}
            maxLength={128}
            value={password}
            readOnly={busy}
            onChange={(event) => edit("password", event.target.value)}
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={passwordDescription}
          />
          {showHint && <p id={passwordHint} className="auth-hint">{form.hint}</p>}
          {errors.password && <p id={passwordError} role="alert" className="auth-field-error">{errors.password}</p>}
        </div>

        {errors.form && <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert">{errors.form}</p>}
        <Button type="submit" className="auth-submit" disabled={busy} aria-busy={busy || undefined}>
          {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
          {form.submit}
        </Button>
      </form>
      <p className="site-switch">
        {form.switchTo.question} <Link className="site-link" href={form.switchTo.href}>{form.switchTo.label}</Link>
      </p>
    </>
  );
}
