"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { leanStills } from "./lean";

// The landing's soft-rise entrances (DESIGN.md "Motion", round 3). The head script in app/page.tsx puts "mt-motion" on
// <html> only with JavaScript on and reduced motion off, and takes it off after 4 s unless a component here has
// started; without it every start state is skipped and the page shows complete.
declare global {
  interface Window {
    mtMotionFallback?: ReturnType<typeof setTimeout>;
  }
}

function motionOn() {
  if (!document.documentElement.classList.contains("mt-motion")) return false;
  clearTimeout(window.mtMotionFallback);
  return true;
}

/** Calls `onShow` once for the targets that come into view together, then stops watching them. A target plays only
 *  once at least `threshold` of it is in view: the observer's first report also lists slivers below it. */
function observeOnce(targets: Element[], threshold: number, onShow: (shown: Element[]) => void) {
  if (!("IntersectionObserver" in window)) {
    onShow(targets);
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    const shown = entries.filter((entry) => entry.intersectionRatio >= threshold).map((entry) => entry.target);
    for (const target of shown) observer.unobserve(target);
    if (shown.length) onShow(shown);
  }, { threshold });
  for (const target of targets) observer.observe(target);
  return () => observer.disconnect();
}

/** A feature row: plays once when a quarter of it is in view (its copy, then its piece 120 ms later, in CSS). */
export function RevealRow(props: ComponentProps<"article">) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = ref.current;
    if (!row || !motionOn()) return;
    return observeOnce([row], 0.25, () => row.classList.add("in"));
  }, []);
  return <article ref={ref} {...props} />;
}

/** The sample wall: each poster rises when 15% of it is in view; posters arriving together follow 45 ms apart. */
export function RevealWall(props: ComponentProps<"ol">) {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const wall = ref.current;
    if (!wall || !motionOn()) return;
    return observeOnce([...wall.children], 0.15, (shown) => shown.forEach((tile, n) => {
      (tile as HTMLElement).style.setProperty("--d", `${n * 45}ms`);
      tile.classList.add("in");
    }));
  }, []);
  return <ol ref={ref} {...props} />;
}

/** The hero's stills and sample card: they settle once the stills have decoded, at most 1.2 s after they arrive, and the
 *  stills lean with the mouse from then on. */
export function RevealStage(props: ComponentProps<"div">) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stage = ref.current;
    if (!stage || !motionOn()) return;
    let live = true;
    const stopLean = leanStills(stage);
    const decoded = Promise.all([...stage.querySelectorAll("img")].map((img) => img.decode().catch(() => {})));
    const atMost = new Promise((resolve) => setTimeout(resolve, 1200));
    Promise.race([decoded, atMost]).then(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (live) stage.classList.add("in");
      }));
    });
    return () => {
      live = false;
      stopLean();
    };
  }, []);
  return <div ref={ref} {...props} />;
}
