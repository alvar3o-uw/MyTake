"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Field, MIN_PASSWORD, Submit, TOO_MANY } from "@/app/_site/form-parts";
import { SignOutButton } from "@/app/library/sign-out-button";
import { buttonVariants } from "@/components/ui/button";
import { getLiveSession, resetPassword } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

type Values = { password: string; confirm: string };
type Errors = { [field in keyof Values]?: string } & { form?: string };
/** After a reset: another account still signed in here, or the session couldn't be read. */
type Done = "signed-in" | "unknown";

const problems = ({ password, confirm }: Values) => ({
  password: password.length < MIN_PASSWORD ? "Use at least 8 characters" : undefined,
  confirm: confirm !== password ? "Passwords don't match" : undefined,
});

/** Set a new password from the reset email's link (F3 AC5–AC8): the token comes from the URL fragment and stays in
 *  memory; both fields are checked before sending; a used or expired link shows the broken state. */
export function ResetPasswordForm() {
  const id = useId();
  const router = useRouter();
  const [token, setToken] = useState<string | null>(); // undefined until the fragment is read, null if it had none
  const [broken, setBroken] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [values, setValues] = useState<Values>({ password: "", confirm: "" });
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const read = useRef(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const brokenRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);

  // The fragment never reaches the server or its logs. Read it once (React's dev double effect included) and take it
  // out of the address bar and the history entry at once, keeping Next's own history state.
  useEffect(() => {
    if (read.current) return;
    read.current = true;
    const { hash, pathname, search } = window.location;
    if (hash) window.history.replaceState(window.history.state, "", pathname + search);
    setToken(new URLSearchParams(hash.slice(1)).get("token"));
  }, []);

  // A flagged field clears its error as soon as it's corrected (typing in either can fix "don't match"); a new
  // problem waits for a submit.
  function edit(field: keyof Values, value: string) {
    const next = { ...values, [field]: value };
    setValues(next);
    const found = problems(next);
    setErrors((current) => ({
      ...current,
      password: current.password && found.password,
      confirm: current.confirm && found.confirm,
    }));
  }

  function show(state: () => void, focus: { current: HTMLElement | null }) {
    flushSync(() => {
      setBusy(false);
      state();
    });
    focus.current?.focus();
  }

  // A reset ends every session of its account, so a session still here belongs to another account; proxy.ts would
  // send /sign-in on to /library and the notice would never show, so say it here instead.
  async function finish() {
    let signedIn: boolean | null = null; // null: couldn't tell
    try {
      const { data, error } = await getLiveSession();
      if (!error) signedIn = Boolean(data?.session);
    } catch {
      // No answer: can't tell.
    }
    if (signedIn === false) {
      router.replace("/sign-in?reset=done"); // stays busy until sign-in opens
      return;
    }
    show(() => setDone(signedIn ? "signed-in" : "unknown"), doneRef);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !token) return;
    const found = problems(values);
    if (found.password || found.confirm) {
      flushSync(() => setErrors(found));
      (found.password ? passwordRef : confirmRef).current?.focus();
      return;
    }

    setErrors({});
    setBusy(true);
    let status = 0;
    let code: string | undefined;
    try {
      const { error } = await resetPassword({ newPassword: values.password, token });
      if (!error) {
        await finish();
        return;
      }
      ({ status, code } = error);
    } catch {
      // No answer from the server: status 0.
    }
    if (status === 400 && code === "INVALID_TOKEN") {
      show(() => setBroken(true), brokenRef);
      return;
    }
    show(() => setErrors({
      form: status === 429 ? TOO_MANY : "Couldn't set your password. Check your connection and try again.",
    }), alertRef);
  }

  // Until the fragment is read (the server's HTML, then the first paint), only the heading shows: never the broken
  // state for a link that works.
  if (token === undefined) return null;

  if (token === null || broken) {
    return (
      <div className="auth-form auth-done">
        <h2 ref={brokenRef} tabIndex={-1} className="auth-done-head">This link is broken or has expired</h2>
        <Link className={cn(buttonVariants(), "auth-submit")} href="/forgot-password">Get a new link</Link>
      </div>
    );
  }

  if (done) {
    return (
      <div className="auth-form auth-done">
        {done === "signed-in" ? (
          <>
            <p ref={doneRef} tabIndex={-1} role="status" className="auth-done-line">
              Password changed. Sign out to sign in with the new password.
            </p>
            <SignOutButton className="auth-signout" to="/sign-in?reset=done" />
          </>
        ) : (
          <>
            <p ref={doneRef} tabIndex={-1} role="status" className="auth-done-line">
              Password changed. Sign in with your new password.
            </p>
            <Link
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "auth-done-action hover:text-foreground")}
              href="/sign-in"
            >
              Sign in
            </Link>
          </>
        )}
      </div>
    );
  }

  return (
    // method="post": a submit before the page's JavaScript runs never puts a password in the URL.
    <form className="auth-form" method="post" onSubmit={submit} noValidate>
      <Field
        ref={passwordRef}
        id={`${id}-password`}
        label="New password"
        hint="At least 8 characters"
        error={errors.password}
        name="new-password"
        type="password"
        autoComplete="new-password"
        maxLength={128}
        value={values.password}
        readOnly={busy}
        onChange={(event) => edit("password", event.target.value)}
      />
      <Field
        ref={confirmRef}
        id={`${id}-confirm`}
        label="Confirm new password"
        error={errors.confirm}
        name="confirm-password"
        type="password"
        autoComplete="new-password"
        maxLength={128}
        value={values.confirm}
        readOnly={busy}
        onChange={(event) => edit("confirm", event.target.value)}
      />
      {errors.form && <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert">{errors.form}</p>}
      <Submit busy={busy}>Save new password</Submit>
    </form>
  );
}
