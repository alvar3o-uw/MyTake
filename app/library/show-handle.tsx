"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { SHOW_POSTER_SIZES } from "@/app/shows/[id]/poster-sizes";
import { ShowSkeleton } from "@/app/shows/[id]/show-skeleton";
import { carryShow } from "@/app/shows/carried";
import { slideToShow } from "@/app/shows/slide";
import { posterSrcSet } from "./badges";
import { plainClick } from "./controls";
import type { LibraryItem } from "./types";

/** Motion 1 (DESIGN.md): three quick double bounces, 2 s apart from 0.4 s after the panel opens (0.4, 2.4 and 4.4 s),
 *  then rest; every bounce is over by 5 s, so WCAG 2.2.2 needs no pause control. Each 2 s cycle moves only in its
 *  first 0.6 s; the third cycle stops once its bounce is done. A pause (hover, typing) can't push motion past 5 s:
 *  the bounce ends there, and once ended it never plays again. */
const HANDLE_BOUNCE = { delay: 400, duration: 2000, iterations: 2.3 };
const BOUNCE_END_MS = 5000;
const BOUNCE_KEYFRAMES: Keyframe[] = [
  { offset: 0, transform: "translateX(0px)", easing: "ease-in-out" },
  { offset: 0.0875, transform: "translateX(-6px)", easing: "ease-in-out" },
  { offset: 0.175, transform: "translateX(0px)", easing: "ease-in-out" },
  { offset: 0.2375, transform: "translateX(-3px)", easing: "ease-in-out" },
  { offset: 0.3, transform: "translateX(0px)" },
  { offset: 1, transform: "translateX(0px)" },
];

/** The phone's bar points right, so it nudges right. */
const BAR_KEYFRAMES: Keyframe[] = BOUNCE_KEYFRAMES.map((frame) => ({
  ...frame, transform: String(frame.transform).replace("-", ""),
}));

/** The edit panel's way to the show page (R14): a vertical "Open Show" handle down the panel's right edge (below
 *  768px a bar pinned along its bottom, its one arrow pointing right: library.css), a link
 *  to /shows/<entry id> with prefetch off (the page costs TMDB calls), so those start only when a pointer, a finger or
 *  focus reaches it. A pointer click slides the page in (Motion 2) with the entry's own details already on it; Enter or
 *  Space navigate without the slide. `bounce`: the panel opened from a pointer (not the keyboard or the URL). */
export function ShowHandle({ item, bounce }: { item: LibraryItem; bounce: boolean }) {
  const router = useRouter();
  const ref = useRef<HTMLAnchorElement>(null);
  const href = `/shows/${item.id}`;
  const warmed = useRef(false);

  // The page's poster is a bigger file than the panel's: have it ready before the slide needs it.
  const poster = item.title?.posterUrl;
  useEffect(() => {
    if (!poster) return;
    const image = new Image();
    image.sizes = SHOW_POSTER_SIZES;
    image.srcset = posterSrcSet(poster);
  }, [poster]);

  /** Once per panel: the page's shell and code, and TMDB's episode lists into the server's cache. Best effort. */
  function warm() {
    if (warmed.current) return;
    warmed.current = true;
    router.prefetch(href);
    fetch(`/api${href}/warm`).catch(() => {});
  }

  // The bounce pauses while the pointer is on the handle or a field in the panel has focus, and stops when the
  // panel closes. Never under reduced motion.
  useEffect(() => {
    const handle = ref.current;
    const panel = handle?.closest<HTMLElement>(".lib-panel");
    if (!bounce || !handle || !panel || typeof handle.animate !== "function") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const bar = handle.offsetWidth > handle.offsetHeight;
    const animation = handle.animate(bar ? BAR_KEYFRAMES : BOUNCE_KEYFRAMES, { ...HANDLE_BOUNCE, easing: "linear" });
    let ended = false;
    const end = () => { ended = true; };
    const cutOff = setTimeout(() => {
      if (!ended) animation.cancel();
      end();
    }, BOUNCE_END_MS);
    animation.addEventListener("finish", end);
    let hovered = false;
    let typing = false;
    let paused = false;
    const sync = () => {
      if (ended) return;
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
      clearTimeout(cutOff);
      animation.removeEventListener("finish", end);
      animation.cancel();
      handle.removeEventListener("pointerenter", enter);
      handle.removeEventListener("pointerleave", leave);
      panel.removeEventListener("focusin", focusIn);
      panel.removeEventListener("focusout", focusOut);
    };
  }, [bounce]);

  function open(event: MouseEvent<HTMLAnchorElement>) {
    // A click with no pointer press (assistive tech) and modified clicks follow the link without the slide.
    if (event.detail === 0 || !plainClick(event)) return;
    carryShow(href, item);
    if (slideToShow(href, <ShowSkeleton item={item} />, router.push)) event.preventDefault();
  }

  // Enter or Space go straight to the page, with no slide (keyboard-started actions get no motion). A link answers
  // only Enter on its own; Space would scroll the panel.
  function key(event: KeyboardEvent<HTMLAnchorElement>) {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    carryShow(href, item);
    router.push(href);
  }

  return (
    <div className="lib-handle-dock">
      <Link ref={ref} href={href} prefetch={false} className="lib-handle"
        onPointerEnter={warm} onPointerDown={warm} onFocus={warm} onClick={open} onKeyDown={key}>
        <ChevronLeft aria-hidden="true" strokeWidth={2.5} />
        <span className="lib-handle-label">Open Show</span>
        <ChevronLeft aria-hidden="true" strokeWidth={2.5} />
      </Link>
    </div>
  );
}
