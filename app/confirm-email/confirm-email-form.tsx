"use client";

import { UserRound } from "lucide-react";
import Link from "next/link";
import { use, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { focusOnArrival, takeToken } from "@/app/_site/email-link";
import { Field, Submit, TOO_MANY } from "@/app/_site/form-parts";
import { spinnerGone } from "@/app/library/hooks";
import { SignOutButton } from "@/app/library/sign-out-button";
import { confirmEmail } from "@/lib/auth-client";

const NO_PASSWORD = "Enter your password";
const WRONG_PASSWORD = "That's not the password you signed up with.";
const CANT_CONFIRM = "Couldn't confirm your email. Check your connection and try again.";

/** The email a token confirms, from its public payload (`header.payload.signature`, base64url JSON); null when the
 *  token isn't that shape. Nothing else is checked here: the signature and expiry are the server's to judge. */
function emailIn(token: string) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const bytes = Uint8Array.from(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    const { email } = JSON.parse(new TextDecoder().decode(bytes));
    return typeof email === "string" && email ? email : null;
  } catch {
    return null;
  }
}

/** Confirm an email from its link (F3b AC5–AC7): the token comes from the URL fragment and stays in memory; the page
 *  names the email, asks for the password chosen at sign-up and, when another account is signed in here, says
 *  confirming switches to it; nothing is sent until "Confirm Email" is clicked, then a full page load of the library
 *  or sign-in. A wrong password keeps the page and its link; a link the browser can't read, or the server refuses,
 *  shows the broken state. `signedInAs` is the server's read of who is signed in. */
export function ConfirmEmailForm({ signedInAs }: { signedInAs: Promise<string | null> }) {
  const other = use(signedInAs);
  const id = useId();
  const [token, setToken] = useState<string | null>(); // undefined until the fragment is read, null if it had none
  const [broken, setBroken] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string>();
  const [alert, setAlert] = useState<string>();
  const [busy, setBusy] = useState(false);
  const read = useRef(false);
  const inFlight = useRef(false);
  const queuedToken = useRef<string | null | undefined>(undefined);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);

  // A flagged password clears its error once there's something typed; a new problem waits for a submit.
  function edit(value: string) {
    setPassword(value);
    if (value) setPasswordError(undefined);
  }

  // A link starts clean: a password typed for another one goes with it.
  function showLink(next: string | null) {
    setToken(next);
    setBroken(false);
    setPassword("");
    setPasswordError(undefined);
    setAlert(undefined);
    setBusy(false);
  }

  // Read the fragment once on arrival (React's dev double effect included), and again whenever another confirm link
  // opens in this tab. A pending confirmation can change the session cookie, so wait for its result first.
  useEffect(() => {
    if (!read.current) {
      read.current = true;
      setToken(takeToken());
    }
    function another() {
      const next = takeToken();
      if (inFlight.current) queuedToken.current = next;
      else showLink(next);
    }
    window.addEventListener("hashchange", another);
    return () => window.removeEventListener("hashchange", another);
  }, []);

  async function confirm(event: FormEvent<HTMLFormElement>, sent: string) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!password) {
      flushSync(() => {
        setPasswordError(NO_PASSWORD);
        setAlert(undefined);
      });
      passwordRef.current?.focus();
      return;
    }

    inFlight.current = true;
    setPasswordError(undefined);
    setAlert(undefined);
    setBusy(true);
    const since = Date.now();

    let status = 0;
    let code: string | undefined;
    try {
      const { data, error } = await confirmEmail({ token: sent, password });
      if (!error) {
        // A full page load, busy until it lands: the session cookie may now be another account's, so no screen this
        // tab has cached may show. Already confirmed means no session: sign in.
        window.location.replace(data.status === "confirmed" ? "/library?verified=1" : "/sign-in?verified=1");
        return;
      }
      ({ status, code } = error);
    } catch {
      // No answer from the server: status 0.
    }
    const wrongPassword = status === 400 && code === "INVALID_PASSWORD";
    const rejectedLink = !wrongPassword && (status === 400 || status === 401);
    if (rejectedLink && queuedToken.current === undefined) {
      await spinnerGone(since); // the broken state replaces the form, spinner and all
    }
    inFlight.current = false;
    const next = queuedToken.current;
    queuedToken.current = undefined;
    if (next !== undefined) {
      flushSync(() => showLink(next));
      return;
    }
    flushSync(() => {
      setBusy(false);
      if (wrongPassword) setPasswordError(WRONG_PASSWORD);
      else if (rejectedLink) setBroken(true);
      else setAlert(status === 429 ? TOO_MANY : CANT_CONFIRM);
    });
    (wrongPassword ? passwordRef : alertRef).current?.focus();
  }

  // Until the fragment is read (the server's HTML, then the first paint), only the heading shows: never the broken
  // state for a link that works.
  if (token === undefined) return null;

  const email = token ? emailIn(token) : null;
  if (!token || !email || broken) {
    return (
      <div className="auth-form auth-done">
        <h2 ref={focusOnArrival} tabIndex={-1} className="auth-done-head">This link is broken or has expired</h2>
        {other !== null ? (
          <>
            <p className="auth-done-line">You&apos;re signed in as {other}. Sign out to sign in and get a new link.</p>
            <SignOutButton className="auth-signout auth-done-action" to="/sign-in" />
          </>
        ) : (
          <p className="auth-done-line"><Link className="site-link" href="/sign-in">Sign in</Link> to get a new one.</p>
        )}
        <p className="auth-done-line auth-done-more">
          <Link className="site-link" href="/forgot-password">Forgot Password?</Link>
        </p>
      </div>
    );
  }

  const switching = other !== null && other.toLowerCase() !== email.toLowerCase();
  return (
    // method="post": a submit before the page's JavaScript runs never puts a password in the URL.
    <form className="auth-form" method="post" onSubmit={(event) => confirm(event, token)} noValidate>
      <p className="auth-done-line">
        Enter the password you signed up with to confirm <span className="auth-done-email">{email}</span>.
      </p>
      {switching && (
        <p className="site-notice auth-switch">
          <UserRound aria-hidden="true" />
          <span>You&apos;re signed in as {other}. Confirming signs you in as {email} instead.</span>
        </p>
      )}
      <Field
        ref={passwordRef}
        id={`${id}-password`}
        label="Password"
        error={passwordError}
        name="password"
        type="password"
        autoComplete="current-password"
        value={password}
        readOnly={busy}
        onChange={(event) => edit(event.target.value)}
      />
      {alert && <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert">{alert}</p>}
      <Submit busy={busy}>Confirm Email</Submit>
      <p className="auth-done-line">
        Didn&apos;t choose a password? <Link className="site-link" href="/forgot-password">Set a new one.</Link>
      </p>
    </form>
  );
}
