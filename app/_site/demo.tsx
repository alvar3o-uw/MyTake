"use client";

import { useRouter } from "next/navigation";
import { createContext, Suspense, use, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useDelayedFlag } from "@/app/library/hooks";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { signOut } from "@/lib/auth-client";
import { demoMethod, demoPath } from "@/lib/demo-path";

// The demo account's screens (demo-account plan, slice 4): Try the Demo with its terms (landing and sign-in), and the
// banner on every signed-in page.

const TERMS = "A private demo for 24 hours. Add up to 30 titles; deleting one doesn't give it back.";
const UNREACHABLE = "Couldn't start the demo. Check your connection and try again.";
const SWITCHED_OFF = "The demo is off right now. Try again later."; // a 404: DEMO_ENABLED went off after the page loaded
const DEMO_ADDS = 30;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

// ---------- Try the Demo ----------

/** Shared with the form beside the button (sign-in): one thing starts at a time, so each locks while the other runs. */
const DemoLock = createContext<{ locked: boolean; onBusy: (busy: boolean) => void }>({
  locked: false,
  onBusy: () => {},
});

export function DemoLockProvider({ locked, onBusy, children }: {
  locked: boolean;
  onBusy: (busy: boolean) => void;
  children: ReactNode;
}) {
  return <DemoLock value={{ locked, onBusy }}>{children}</DemoLock>;
}

/** Try the Demo and its terms line, once `enabled` (the server's switch, read per request) says the demo is on. */
export function DemoTry({ enabled }: { enabled?: Promise<boolean> }) {
  if (!enabled) return null;
  return (
    <Suspense fallback={null}>
      <DemoGate enabled={enabled} />
    </Suspense>
  );
}

function DemoGate({ enabled }: { enabled: Promise<boolean> }) {
  return use(enabled) ? <DemoStart /> : null;
}

/** Posts to the demo endpoint (BotID's client marks the request), then opens the redirectTo it answers; busy with the
 *  label kept until the library opens, never optimistic. A refusal shows the endpoint's own message under the
 *  button (a 404 says the demo is off), and the button works again. */
function DemoStart() {
  const router = useRouter();
  const { locked, onBusy } = useContext(DemoLock);
  const termsId = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const showSpinner = useDelayedFlag(busy);

  async function start() {
    if (busy || locked) return;
    setFailure(null);
    setBusy(true);
    onBusy(true);
    let message = UNREACHABLE;
    try {
      const response = await fetch(demoPath, { method: demoMethod });
      const body = await response.json().catch(() => null) as { redirectTo?: unknown; message?: unknown } | null;
      const to = body?.redirectTo;
      // Only a path on this site: the reply never sends anyone elsewhere.
      if (response.ok && typeof to === "string" && to.startsWith("/") && !to.startsWith("//")) {
        router.replace(to); // stays busy until the library opens
        return;
      }
      if (response.status === 404) message = SWITCHED_OFF;
      else if (typeof body?.message === "string" && body.message) message = body.message;
    } catch {
      // No answer from the server.
    }
    flushSync(() => {
      setBusy(false);
      onBusy(false);
      setFailure(message);
    });
    alertRef.current?.focus();
  }

  return (
    <div className="demo-try">
      <Button
        variant="outline"
        className="demo-start"
        onClick={start}
        disabled={busy || locked}
        aria-busy={busy || undefined}
        aria-describedby={termsId}
      >
        {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
        Try the Demo
      </Button>
      <p id={termsId} className="demo-terms">{TERMS}</p>
      {failure && <p ref={alertRef} role="alert" tabIndex={-1} className="auth-alert demo-alert">{failure}</p>}
    </div>
  );
}

// ---------- The banner ----------

export type DemoStatus = { endsAt: number; addsLeft: number };

const DemoStatusContext = createContext<Promise<DemoStatus | null> | null>(null);

/** Set by the signed-in pages' layouts: the session's demo deadline and adds left, or null for a real account. */
export function DemoStatusProvider({ status, children }: { status: Promise<DemoStatus | null>; children: ReactNode }) {
  return <DemoStatusContext value={status}>{children}</DemoStatusContext>;
}

/** The demo banner, above the signed-in top bar (it scrolls away with the page); nothing for a real account. */
export function DemoBar({ inert }: { inert?: boolean }) {
  const status = useContext(DemoStatusContext);
  if (!status) return null;
  return (
    <Suspense fallback={null}>
      <DemoBanner status={status} inert={inert} />
    </Suspense>
  );
}

/** "23 h" while an hour or more is left, else "45 min" (at least 1). */
function timeLeft(endsAt: number, now: number) {
  const left = Math.max(0, endsAt - now);
  return left >= HOUR_MS ? `${Math.floor(left / HOUR_MS)} h` : `${Math.max(1, Math.floor(left / MINUTE_MS))} min`;
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function DemoBanner({ status, inert }: { status: Promise<DemoStatus | null>; inert?: boolean }) {
  const demo = use(status);
  const now = useNow();
  if (!demo) return null;
  const line = `Private to you, ends in ${timeLeft(demo.endsAt, now)}. ${demo.addsLeft} of ${DEMO_ADDS} adds left.`;
  return (
    <div className="demo-bar" role="region" aria-label="Demo account" inert={inert}>
      <div className="demo-bar-inner">
        <p className="demo-bar-text">
          <strong>Demo account.</strong> <span suppressHydrationWarning>{line}</span>
        </p>
        <DemoSignUp />
      </div>
    </div>
  );
}

/** Sign Up from the demo: signs out of it first (nothing carries over, AC14), then the sign-up page. */
function DemoSignUp() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function leave() {
    if (busy) return;
    setFailed(false);
    setBusy(true);
    try {
      const { error } = await signOut();
      if (error) throw error;
      router.replace("/sign-up");
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }

  return (
    <>
      <button type="button" className="site-link demo-bar-signup" onClick={leave} aria-busy={busy || undefined}>
        Sign Up
      </button>
      {failed && <p role="alert" className="demo-bar-error">Couldn&apos;t sign out. Try again.</p>}
    </>
  );
}
