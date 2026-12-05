"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Field, Submit, TOO_MANY } from "@/app/_site/form-parts";
import { deleteUser } from "@/lib/auth-client";

/** Delete the signed-in account (F3 AC11, AC12). The password is the confirmation, so there's no extra dialog: an
 *  empty one sends nothing, a wrong one says so on the field, and success leaves for the landing. */
export function DeleteAccountForm() {
  const id = useId();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [alert, setAlert] = useState<string>();
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);

  // The field's error ("Enter your password", "Password is wrong") clears once something new is typed.
  function edit(value: string) {
    setPassword(value);
    if (error && value) setError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!password) {
      flushSync(() => {
        setError("Enter your password");
        setAlert(undefined);
      });
      passwordRef.current?.focus();
      return;
    }

    setError(undefined);
    setAlert(undefined);
    setBusy(true);
    let status = 0;
    let code: string | undefined;
    try {
      const { error: refused } = await deleteUser({ password });
      if (!refused) {
        // A full load, not the router: it drops the router's cached signed-in pages. Stays busy until it lands.
        window.location.replace("/?account=deleted");
        return;
      }
      ({ status, code } = refused);
    } catch {
      // No answer from the server: status 0.
    }
    if (status === 400 && code === "INVALID_PASSWORD") {
      flushSync(() => {
        setBusy(false);
        setError("Password is wrong");
      });
      passwordRef.current?.focus();
      return;
    }
    flushSync(() => {
      setBusy(false);
      setAlert(status === 429 ? TOO_MANY : "Couldn't delete your account. Check your connection and try again.");
    });
    alertRef.current?.focus();
  }

  return (
    // method="post": a submit before the page's JavaScript runs never puts the password in the URL.
    <form className="auth-form acct-form" method="post" onSubmit={submit} noValidate>
      <Field
        ref={passwordRef}
        id={`${id}-password`}
        label="Password"
        error={error}
        name="password"
        type="password"
        autoComplete="current-password"
        maxLength={128}
        value={password}
        readOnly={busy}
        onChange={(event) => edit(event.target.value)}
      />
      {alert && <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert">{alert}</p>}
      <Submit busy={busy} variant="destructive">Delete account</Submit>
    </form>
  );
}
