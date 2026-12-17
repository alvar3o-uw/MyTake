"use client";

import Link from "next/link";
import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Notice } from "@/app/_site/chrome";
import { Field, MIN_PASSWORD, Submit, TOO_MANY } from "@/app/_site/form-parts";
import { changePassword } from "@/lib/auth-client";

type Values = { current: string; password: string; confirm: string };
type Errors = { [field in keyof Values]?: string } & { form?: string };

const blank: Values = { current: "", password: "", confirm: "" };
const WRONG_CURRENT = "That's not your current password.";
const TOO_SHORT = "Use at least 8 characters";
const TOO_LONG = "Use at most 128 characters";
const MAX_PASSWORD = 128; // Better Auth's maximum
const EXPIRED = "expired"; // the form's alert for a 401, with its Sign In link

// Checked before sending, as the reset form: the first problem's field gets the focus. No maxLength on the fields: a
// long paste would be cut silently, so the length is checked here instead.
const problems = ({ current, password, confirm }: Values): Errors => ({
  current: current ? undefined : "Enter your current password",
  password: password.length < MIN_PASSWORD ? TOO_SHORT : password.length > MAX_PASSWORD ? TOO_LONG : undefined,
  confirm: confirm !== password ? "Passwords don't match" : undefined,
});

/** Change the password while signed in (F7 AC3–AC5, AC7). The server signs out every other device; this browser
 *  keeps a fresh session, so success stays here: the fields clear and a notice says so. Pending, never optimistic. */
export function ChangePasswordForm() {
  const id = useId();
  const [values, setValues] = useState<Values>(blank);
  const [errors, setErrors] = useState<Errors>({});
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const currentRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);

  // A flagged field clears its error once it's corrected (typing in either new field can fix "don't match"); a new
  // problem waits for a submit. The success notice goes with the first edit.
  function edit(field: keyof Values, value: string) {
    const next = { ...values, [field]: value };
    setValues(next);
    setDone(false);
    const found = problems(next);
    setErrors((now) => ({
      current: now.current && (field === "current" ? found.current : now.current),
      password: now.password && (field === "password" ? found.password : now.password),
      confirm: now.confirm && found.confirm,
    }));
  }

  function focus(field: keyof Values | "form") {
    ({ current: currentRef, password: passwordRef, confirm: confirmRef, form: alertRef })[field].current?.focus();
  }

  function show(state: Errors, field: keyof Values | "form") {
    flushSync(() => {
      setBusy(false);
      setErrors(state);
    });
    focus(field);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const found = problems(values);
    const first = (["current", "password", "confirm"] as const).find((field) => found[field]);
    if (first) {
      flushSync(() => {
        setErrors(found);
        setDone(false);
      });
      focus(first);
      return;
    }

    setErrors({});
    setDone(false);
    setBusy(true);
    let status = 0;
    let code: string | undefined;
    try {
      const { error } = await changePassword({
        currentPassword: values.current, newPassword: values.password, revokeOtherSessions: true,
      });
      if (!error) {
        flushSync(() => {
          setBusy(false);
          setValues(blank);
          setDone(true);
        });
        return;
      }
      ({ status, code } = error);
    } catch {
      // No answer from the server: status 0.
    }
    // The session ended (signed out elsewhere, or expired): retrying here can't work, so say so, point to sign-in
    // and drop the passwords.
    if (status === 401) {
      flushSync(() => {
        setBusy(false);
        setValues(blank);
        setErrors({ form: EXPIRED });
      });
      focus("form");
    } else if (status === 400 && code === "INVALID_PASSWORD") show({ current: WRONG_CURRENT }, "current");
    else if (status === 400 && code === "PASSWORD_TOO_SHORT") show({ password: TOO_SHORT }, "password");
    else if (status === 400 && code === "PASSWORD_TOO_LONG") show({ password: TOO_LONG }, "password");
    else show({
      form: status === 429 ? TOO_MANY : "Couldn't change your password. Check your connection and try again.",
    }, "form");
  }

  const field = (name: keyof Values) => ({
    id: `${id}-${name}`,
    error: errors[name],
    type: "password",
    value: values[name],
    readOnly: busy,
    onChange: (event: { target: { value: string } }) => edit(name, event.target.value),
  });

  return (
    // method="post": a submit before the page's JavaScript runs never puts a password in the URL.
    <form className="auth-form acct-form" method="post" onSubmit={submit} noValidate>
      {done && <Notice>Password changed. Other devices are signed out.</Notice>}
      <Field ref={currentRef} {...field("current")} label="Current Password" name="currentPassword" autoComplete="current-password" />
      <Field ref={passwordRef} {...field("password")} label="New Password" hint="At least 8 characters" name="newPassword"
        autoComplete="new-password" />
      <Field ref={confirmRef} {...field("confirm")} label="Confirm New Password" name="confirmPassword" autoComplete="new-password" />
      {errors.form && (
        <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert">
          {errors.form === EXPIRED
            ? <>Your session ended. <Link className="site-link" href="/sign-in">Sign In</Link> to change your password.</>
            : errors.form}
        </p>
      )}
      <Submit busy={busy}>Change Password</Submit>
    </form>
  );
}
