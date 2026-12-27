"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { carriedRoute } from "./carried";
import "./[id]/show.css";
import "./slide.css";

// Motion 2 (DESIGN.md): the show page slides in from the right edge over the library (480 ms) and back out (420 ms),
// as a view transition: the browser keeps a still of the page being left while the new one moves, so the route can
// change underneath at any moment. Pointer clicks only; reduced motion fades (200 ms). Without view transitions the
// links just navigate.

/** The page sliding in (`page`: its loading state, `offset`: the demo banner's height on top), from the click until the
 *  show page is in and the slide is over; then it fades off the page (`leaving`). */
type Arriving = { path: string; page: ReactNode; offset: number; slid: boolean; leaving: boolean };
let arriving: Arriving | null = null;
const listeners = new Set<() => void>();
const waiters = new Set<{ path: string; arrived: () => void }>();
const ARRIVAL_WAIT_MS = 3000;
const OVERLAY_LIMIT_MS = 10_000;
const LEAVE_MS = 200; // --mt-fade

function setArriving(next: Arriving | null) {
  arriving = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const root = () => document.documentElement;

function endSlide(kinds: string[]) {
  if (kinds.includes(root().dataset.showSlide ?? "")) delete root().dataset.showSlide;
}

/** Resolves once the route at `path` is in (the host sees it), or after a few seconds. */
function arrival(path: string) {
  return new Promise<void>((resolve) => {
    const waiter = { path, arrived: () => resolve() };
    waiters.add(waiter);
    setTimeout(() => {
      waiters.delete(waiter);
      resolve();
    }, ARRIVAL_WAIT_MS);
  });
}

/** From the panel's handle: the navigation starts first, then the page's loading state slides in over a still of
 *  the library. Returns false when the browser can't slide (the link then navigates as usual). */
export function slideToShow(path: string, page: ReactNode, push: (href: string) => void) {
  if (typeof document.startViewTransition !== "function") return false;
  push(path);
  const kinds = ["in", "fade-in"];
  // The show page has the demo banner above its top bar, so the page riding in leaves its room.
  const offset = document.querySelector<HTMLElement>(".demo-bar")?.offsetHeight ?? 0;
  const next: Arriving = { path, page, offset, slid: false, leaving: false };
  root().dataset.showSlide = reduced() ? "fade-in" : "in";
  let expired = false;
  const transition = document.startViewTransition(() => {
    if (!expired) flushSync(() => setArriving(next));
  });
  // A page that never comes in gives the library back.
  setTimeout(() => {
    expired = true;
    if (arriving && arriving.page !== page) return; // a later slide's
    setArriving(null);
    endSlide(kinds);
  }, OVERLAY_LIMIT_MS);
  transition.finished.finally(() => {
    if (arriving === next) setArriving({ ...next, slid: true });
    else endSlide(kinds);
  });
  return true;
}

/** "← Library": the page slides back out to the right once the library is in under it. */
function slideToLibrary(path: string, push: (href: string) => void) {
  if (typeof document.startViewTransition !== "function") return false;
  const kinds = ["out", "fade-out"];
  root().dataset.showSlide = reduced() ? "fade-out" : "out";
  const transition = document.startViewTransition(async () => {
    push(path);
    await arrival(path);
  });
  transition.finished.finally(() => endSlide(kinds));
  return true;
}

/** Lives in the root layout so the arriving page outlasts the library it slides over. */
export function ShowSlideHost() {
  const current = useSyncExternalStore(subscribe, () => arriving, () => null);
  const pathname = usePathname();

  useEffect(() => {
    carriedRoute(pathname);
    for (const waiter of waiters) {
      if (waiter.path !== pathname) continue;
      waiters.delete(waiter);
      waiter.arrived();
    }
  }, [pathname]);

  // The loading state fades off the show page once the slide is over and the page is in (never later than 10 s: `slideToShow`).
  useEffect(() => {
    if (!current) return;
    if (current.leaving) {
      const timer = setTimeout(() => setArriving(null), LEAVE_MS);
      return () => clearTimeout(timer);
    }
    if (current.slid && pathname === current.path) {
      setArriving({ ...current, leaving: true });
      endSlide(["in", "fade-in"]);
    }
  }, [current, pathname]);

  // Meanwhile the library under it (the open panel included) is inert: covered, so nothing there takes focus.
  const arrivingRef = useRef<HTMLDivElement>(null);
  const covering = current && !current.leaving ? current.page : null;
  useEffect(() => {
    if (covering === null) return;
    const covered = [...document.body.children].filter((element) =>
      element !== arrivingRef.current && !element.hasAttribute("inert"));
    for (const element of covered) element.setAttribute("inert", "");
    return () => { for (const element of covered) element.removeAttribute("inert"); };
  }, [covering]);

  if (!current) return null;
  return (
    <div ref={arrivingRef} className="show-arriving" data-leaving={current.leaving || undefined} aria-hidden="true" inert>
      {current.offset > 0 && <div className="show-arriving-banner" style={{ height: current.offset }} />}
      <div className="show-arriving-bar">
        <span className="lib-brand">My<span className="lib-brand-take">Take.</span></span>
      </div>
      <div className="show-area">
        {current.page}
      </div>
    </div>
  );
}

/** The show page's way back: "← Library" in the top bar. */
export function BackToLibrary() {
  const router = useRouter();

  function back(event: MouseEvent<HTMLAnchorElement>) {
    if (event.detail === 0 || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (slideToLibrary("/library", router.push)) event.preventDefault();
  }

  return (
    <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }))} href="/library" onClick={back}>
      <ArrowLeft aria-hidden="true" />
      <span className="lib-action-label">Library</span>
    </Link>
  );
}
