"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Field, MIN_PASSWORD, Submit, TOO_MANY } from "@/app/_site/form-parts";
import { spinnerGone } from "@/app/library/hooks";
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

/** The link's token, taken out of the address bar and the history entry at once (keeping Next's own history state),
 *  so the fragment never reaches the server or its logs. An empty token counts as none. */
function takeToken() {
  const { hash, pathname, search } = window.location;
  if (hash) window.history.replaceState(window.history.state, "", pathname + search);
  return new URLSearchParams(hash.slice(1)).get("token") || null;
}

/** Whether a session is still signed in here after the reset; null when it couldn't be read. */
async function stillSignedIn() {
  try {
    const { data, error } = await getLiveSession();
    return error ? null : Boolean(data?.session);
  } catch {
    return null; // No answer: can't tell.
  }
}

/** The broken state's heading takes focus as it appears, once, whether the link had no token or a reply said it's
 *  used or expired. A stable function, so React calls it only when the heading mounts. */
function focusOnArrival(heading: HTMLElement | null) {
  heading?.focus();
}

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
  const link = useRef(0); // counts the links opened in this tab: a reply for an earlier one is dropped
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);

  // Read the fragment once on arrival (React's dev double effect included), and again whenever another reset link
  // opens in this tab: only its fragment differs, so the page stays and the form starts over for the new token.
  useEffect(() => {
    if (!read.current) {
      read.current = true;
      setToken(takeToken());
    }
    function another() {
      link.current += 1;
      setValues({ password: "", confirm: "" });
      setErrors({});
      setBroken(false);
      setDone(null);
      setBusy(false);
      setToken(takeToken());
    }
    window.addEventListener("hashchange", another);
    return () => window.removeEventListener("hashchange", another);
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
    const since = Date.now();
    const sentFor = link.current;
    const current = () => link.current === sentFor;
    // Busy ends with the reply's state, then focus moves to it. A panel that replaces the form waits out the
    // spinner's minimum first; an error keeps the form, whose button holds its own spinner.
    async function show(state: () => void, focus: { current: HTMLElement | null } | null, replacesForm: boolean) {
      if (replacesForm) await spinnerGone(since);
      if (!current()) return;
      flushSync(() => {
        setBusy(false);
        state();
      });
      focus?.current?.focus();
    }

    let status = 0;
    let code: string | undefined;
    try {
      const { error } = await resetPassword({ newPassword: values.password, token });
      if (!error) {
        // A reset ends every session of its account, so a session still here belongs to another account; proxy.ts
        // would send /sign-in on to /library and the notice would never show, so say it here instead.
        const signedIn = await stillSignedIn();
        if (signedIn !== false) await show(() => setDone(signedIn ? "signed-in" : "unknown"), doneRef, true);
        else if (current()) router.replace("/sign-in?reset=done"); // stays busy until sign-in opens
        return;
      }
      ({ status, code } = error);
    } catch {
      // No answer from the server: status 0.
    }
    if (status === 400 && code === "INVALID_TOKEN") await show(() => setBroken(true), null, true);
    else await show(() => setErrors({
      form: status === 429 ? TOO_MANY : "Couldn't set your password. Check your connection and try again.",
    }), alertRef, false);
  }

  // Until the fragment is read (the server's HTML, then the first paint), only the heading shows: never the broken
  // state for a link that works.
  if (token === undefined) return null;

  if (token === null || broken) {
    return (
      <div className="auth-form auth-done">
        <h2 ref={focusOnArrival} tabIndex={-1} className="auth-done-head">This link is broken or has expired</h2>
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
