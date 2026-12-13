"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type MouseEvent } from "react";
import { slideToShow } from "@/app/shows/slide";
import { plainClick } from "./controls";

/** Motion 1 (DESIGN.md): three quick double bounces, 2 s apart from 0.4 s after the panel opens (0.4, 2.4 and 4.4 s),
 *  then rest; every bounce is over by 5 s, so WCAG 2.2.2 needs no pause control. Each 2 s cycle moves only in its
 *  first 0.6 s; the third cycle stops once its bounce is done. */
export const HANDLE_BOUNCE = { delay: 400, duration: 2000, iterations: 2.3 };
const BOUNCE_KEYFRAMES: Keyframe[] = [
  { offset: 0, transform: "translateX(0px)", easing: "ease-in-out" },
  { offset: 0.0875, transform: "translateX(-6px)", easing: "ease-in-out" },
  { offset: 0.175, transform: "translateX(0px)", easing: "ease-in-out" },
  { offset: 0.2375, transform: "translateX(-3px)", easing: "ease-in-out" },
  { offset: 0.3, transform: "translateX(0px)" },
  { offset: 1, transform: "translateX(0px)" },
];

/** The edit panel's way to the show page (R14): a vertical "Open show" handle down the panel's right edge, a link
 *  to /shows/<entry id> with prefetch off (the page costs TMDB calls). A pointer click slides the page in (Motion 2);
 *  Enter or Space just follows the link. `bounce`: the panel opened from a pointer (not the keyboard or the URL). */
export function ShowHandle({ id, bounce }: { id: string; bounce: boolean }) {
  const router = useRouter();
  const ref = useRef<HTMLAnchorElement>(null);
  const href = `/shows/${id}`;

  // The bounce pauses while the pointer is on the handle or a field in the panel has focus, and stops when the
  // panel closes. Never under reduced motion.
  useEffect(() => {
    const handle = ref.current;
    const panel = handle?.parentElement;
    if (!bounce || !handle || !panel || typeof handle.animate !== "function") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = handle.animate(BOUNCE_KEYFRAMES, { ...HANDLE_BOUNCE, easing: "linear" });
    let hovered = false;
    let typing = false;
    let paused = false;
    const sync = () => {
      const pause = hovered || typing;
      if (pause === paused) return;
      paused = pause;
      if (pause) animation.pause();
      else animation.play();
    };
    const enter = () => { hovered = true; sync(); };
    const leave = () => { hovered = false; sync(); };
    const focusIn = (event: FocusEvent) => {
      typing = event.target instanceof Element && event.target.matches("input, textarea");
      sync();
    };
    const focusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && panel.contains(event.relatedTarget)) return;
      typing = false;
      sync();
    };
    handle.addEventListener("pointerenter", enter);
    handle.addEventListener("pointerleave", leave);
    panel.addEventListener("focusin", focusIn);
    panel.addEventListener("focusout", focusOut);
    return () => {
      animation.cancel();
      handle.removeEventListener("pointerenter", enter);
      handle.removeEventListener("pointerleave", leave);
      panel.removeEventListener("focusin", focusIn);
      panel.removeEventListener("focusout", focusOut);
    };
  }, [bounce]);

  function open(event: MouseEvent<HTMLAnchorElement>) {
    // Enter or Space (a click with no pointer presses) and modified clicks follow the link without the slide.
    if (event.detail === 0 || !plainClick(event)) return;
    if (slideToShow(href, router.push)) event.preventDefault();
  }

  return (
    <Link ref={ref} href={href} prefetch={false} className="lib-handle" onClick={open}>
      <ChevronLeft aria-hidden="true" strokeWidth={2.5} />
      <span className="lib-handle-label">Open show</span>
      <ChevronLeft aria-hidden="true" strokeWidth={2.5} />
    </Link>
  );
}
