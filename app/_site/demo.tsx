"use client";

import { useRouter } from "next/navigation";
import {
  createContext, Suspense, use, useContext, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { SPINNER_DELAY_MS, spinnerGone, useDelayedFlag } from "@/app/library/hooks";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { signOut } from "@/lib/auth-client";
import { DEMO_ADD_LIMIT, demoMethod, demoPath } from "@/lib/demo-path";

// The demo account's screens (demo-account plan, slice 4): Try the Demo with its terms (landing and sign-in), and the
// banner on every signed-in page.

const TERMS = `A private demo for 24 hours. Add up to ${DEMO_ADD_LIMIT} titles; deleting one doesn't give it back.`;
const UNREACHABLE = "Couldn't start the demo. Check your connection and try again.";
const SWITCHED_OFF = "The demo is off right now. Try again later."; // a 404: DEMO_ENABLED went off after the page loaded
const CUE_MIN_MS = 400; // once shown, the busy cue stays at least this long (craft.md: 300–500 ms)
const CLOCK_MS = 15_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The busy cue beside a kept label: it spins, or stands still after a keyboard press (no motion on keyboard-started
 *  actions); under reduced motion the Spinner stands still on its own. */
function BusyCue({ still }: { still: boolean }) {
  return (
    <Spinner aria-hidden="true" role="presentation" aria-label={undefined} style={still ? { animation: "none" } : undefined} />
  );
}

// ---------- Starting a demo ----------

/** One start at a time: shared by the buttons on a page (the landing's two) and the form beside one (sign-in); each
 *  locks while another runs. */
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

/** The landing's lock: its two Try the Demo buttons share one pending start. */
export function DemoGroup({ children }: { children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return <DemoLockProvider locked={busy} onBusy={setBusy}>{children}</DemoLockProvider>;
}

/** Posts to the demo endpoint (BotID's client marks the request), then opens the redirectTo it answers; busy with the
 *  label kept until the library opens, never optimistic. A refusal gives the endpoint's own message (a 404 says the
 *  demo is off) beside the control that was pressed, once the busy cue has had its minimum time. */
function useDemoStart() {
  const { locked, onBusy } = useContext(DemoLock);
  const [busy, setBusy] = useState(false);
  const [still, setStill] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const showCue = useDelayedFlag(busy, SPINNER_DELAY_MS, CUE_MIN_MS);

  async function start(event: MouseEvent) {
    if (busy || locked) return;
    const since = Date.now();
    setStill(event.detail === 0); // a key press clicks with detail 0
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
        // A full page load, as Sign Out does: a client navigation keeps the previous demo's search and picks. Stays
        // busy until the library opens.
        window.location.replace(to);
        return;
      }
      if (response.status === 404) message = SWITCHED_OFF;
      else if (typeof body?.message === "string" && body.message) message = body.message;
    } catch {
      // No answer from the server.
    }
    await spinnerGone(since, CUE_MIN_MS);
    flushSync(() => {
      setBusy(false);
      onBusy(false);
      setFailure(message);
    });
    alertRef.current?.focus();
  }

  return { start, busy, locked, failure, alertRef, cue: showCue && <BusyCue still={still} /> };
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

function DemoStart() {
  const termsId = useId();
  const { start, busy, locked, failure, alertRef, cue } = useDemoStart();
  return (
    <div className="demo-try">
      <Button
        variant="outline"
        className="btn-pop demo-start"
        onClick={start}
        disabled={busy || locked}
        aria-busy={busy || undefined}
        aria-describedby={termsId}
      >
        {cue}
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
const DemoEndContext = createContext<{ ended: boolean; onEnded: (ended: boolean) => void }>({
  ended: false,
  onEnded: () => {},
});

/** True once the demo's deadline has passed on this page (never for a real account). Whatever opens over the page
 *  (the library panel, the confirms, the rating editor) closes on it: the banner under it holds what's left to do. */
export const useDemoEnded = () => useContext(DemoEndContext).ended;

/** The shared title lookup budget, with the server's retry interval in whole minutes when available. */
export function demoLookupMessage(result: { ok: boolean; error?: string; retryAfter?: number } | null) {
  if (!result || result.ok || result.error !== "rate-limited") return undefined;
  const minutes = result.retryAfter === undefined ? null : Math.max(1, Math.ceil(result.retryAfter / 60));
  return minutes === null ? "Demo lookup limit reached. Try again later."
    : `Demo lookup limit reached. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

/** Set by the signed-in pages' layouts: the session's demo deadline and adds left, or null for a real account. */
export function DemoStatusProvider({ status, children }: { status: Promise<DemoStatus | null>; children: ReactNode }) {
  const [ended, onEnded] = useState(false);
  return (
    <DemoStatusContext value={status}>
      <DemoEndContext value={{ ended, onEnded }}>{children}</DemoEndContext>
    </DemoStatusContext>
  );
}

/** The demo banner, above the signed-in top bar, scrolls away until the demo ends; nothing for a real account. */
export function DemoBar({ inert }: { inert?: boolean }) {
  const status = useContext(DemoStatusContext);
  if (!status) return null;
  return (
    <Suspense fallback={null}>
      <DemoBanner status={status} inert={inert} />
    </Suspense>
  );
}

/** "23 h" while an hour or more is left, else "45 min" ("1 min" in the last minute; at zero the demo has ended). */
function timeLeft(left: number) {
  return left >= HOUR_MS ? `${Math.floor(left / HOUR_MS)} h` : `${Math.max(1, Math.floor(left / MINUTE_MS))} min`;
}

/** The clock, read every 15 s and at once when a hidden tab comes back (its timers may not have run meanwhile). */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const back = () => { if (!document.hidden) tick(); };
    const timer = setInterval(tick, CLOCK_MS);
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);
  return now;
}

function DemoBanner({ status, inert }: { status: Promise<DemoStatus | null>; inert?: boolean }) {
  const demo = use(status);
  const now = useNow();
  const ended = demo !== null && demo.endsAt <= now;
  const { ended: pageEnded, onEnded } = useContext(DemoEndContext);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => onEnded(ended), [ended, onEnded]);

  // Once it has ended, the page beside the banner stops offering its controls (the server refuses them anyway): the
  // banner's siblings go inert, as the show slide covers the library. It waits for the shared state, so an open panel
  // has let go of its own inert first (React would otherwise take this one off when the panel closes).
  useEffect(() => {
    const bar = barRef.current;
    if (!pageEnded || !bar?.parentElement) return;
    const page = [...bar.parentElement.children].filter((element) => element !== bar && !element.hasAttribute("inert"));
    for (const element of page) element.setAttribute("inert", "");
    return () => { for (const element of page) element.removeAttribute("inert"); };
  }, [pageEnded]);

  if (!demo) return null;
  return (
    <div ref={barRef} className="demo-bar" role="region" aria-label="Demo account" inert={inert}
      data-ended={ended || undefined}>
      <div className="demo-bar-inner">
        {ended ? <DemoEnded /> : (
          <>
            <p className="demo-bar-text">
              <strong>Demo account.</strong> Private to you,{" "}
              <span className="demo-keep" suppressHydrationWarning>ends in {timeLeft(demo.endsAt - now)}</span>.{" "}
              <span className="demo-keep">{demo.addsLeft} of {DEMO_ADD_LIMIT} adds left</span>.
            </p>
            <DemoSignUp />
          </>
        )}
      </div>
    </div>
  );
}

/** At the deadline: the demo has ended (its session reads as signed out from now on); Sign Up, or Try Again for a
 *  fresh demo, started as the landing's button starts one. Each locks while the other runs. */
function DemoEnded() {
  const [starting, setStarting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  return (
    <DemoLockProvider locked={leaving} onBusy={setStarting}>
      <p className="demo-bar-text">
        <strong>Demo ended.</strong> Its 24 hours are up.
      </p>
      <DemoSignUp locked={starting} onBusy={setLeaving} />
      <DemoTryAgain />
    </DemoLockProvider>
  );
}

function DemoTryAgain() {
  const { start, busy, locked, failure, alertRef, cue } = useDemoStart();
  return (
    <>
      <button type="button" className="site-link demo-bar-action" onClick={start} disabled={busy || locked}
        aria-busy={busy || undefined}>
        {cue}
        Try Again
      </button>
      {failure && <p ref={alertRef} role="alert" tabIndex={-1} className="demo-bar-error">{failure}</p>}
    </>
  );
}

/** Sign Up from the demo: signs out of it first (nothing carries over, AC14), then the sign-up page. While it signs
 *  out it's disabled, its label kept beside a still busy cue; a failure says so inline. */
function DemoSignUp({ locked = false, onBusy }: { locked?: boolean; onBusy?: (busy: boolean) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function leave() {
    if (busy || locked) return;
    setFailed(false);
    setBusy(true);
    onBusy?.(true);
    try {
      const { error } = await signOut();
      if (error) throw error;
      router.replace("/sign-up");
    } catch {
      setBusy(false);
      onBusy?.(false);
      setFailed(true);
    }
  }

  return (
    <>
      <button type="button" className="site-link demo-bar-action" onClick={leave} disabled={busy || locked}
        aria-busy={busy || undefined}>
        {busy && <BusyCue still />}
        Sign Up
      </button>
      {failed && <p role="alert" className="demo-bar-error">Couldn&apos;t sign out. Try again.</p>}
    </>
  );
}
