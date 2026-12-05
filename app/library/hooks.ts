"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

// A spinner waits 150–300 ms before showing, and once shown stays at least 300–500 ms (craft.md behaviour rules).
export const SPINNER_DELAY_MS = 200;
export const SPINNER_MIN_MS = 300;

/** True once `on` has held for `delay` ms; once true, stays true for at least `min` ms. */
export function useDelayedFlag(on: boolean, delay = SPINNER_DELAY_MS, min = SPINNER_MIN_MS) {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    if (on === shown) return;
    const wait = on ? delay : Math.max(0, min - (Date.now() - shownAt.current));
    const timer = setTimeout(() => {
      if (on) shownAt.current = Date.now();
      setShown(on);
    }, wait);
    return () => clearTimeout(timer);
  }, [on, shown, delay, min]);
  return shown;
}

/** For a reply that replaces the busy control, so `useDelayedFlag` can't hold its spinner: resolves at once if the
 *  spinner hasn't shown yet (busy began at `since`, a `Date.now()`), else once it has stayed its minimum. */
export async function spinnerGone(since: number) {
  const shownFor = Date.now() - since - SPINNER_DELAY_MS;
  if (shownFor >= 0 && shownFor < SPINNER_MIN_MS) {
    await new Promise((resolve) => setTimeout(resolve, SPINNER_MIN_MS - shownFor));
  }
}

const WIDE = "(min-width: 768px)";

function subscribeWide(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** 768px and up: poster cards, the side panel, the long Add placeholder. */
export function useWide() {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => false);
}
