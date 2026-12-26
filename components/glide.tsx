"use client";

import { useLayoutEffect, useRef } from "react";

const PICKED = ':scope > [data-pressed], :scope > [aria-selected="true"]';

/** The highlight behind a tab row's pick, which slides to the next pick. Goes last inside the row; `pick` is the row's
 *  value. Until it has measured the pick, the pick keeps its own fill (first paint, no JavaScript). It moves at once
 *  after a key press and when the row changes size; globals.css stops the slide under reduced motion. */
export function Glide({ pick }: { pick: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const slides = useRef(false);

  useLayoutEffect(() => {
    const glide = ref.current;
    const row = glide?.parentElement;
    if (!glide || !row) return;

    const place = (slide: boolean) => {
      const picked = row.querySelector<HTMLElement>(PICKED);
      if (!picked?.offsetWidth) { // hidden, or nothing picked: nothing to slide from next time
        delete row.dataset.glide;
        slides.current = false;
        return;
      }
      const next = { translate: `${picked.offsetLeft}px ${picked.offsetTop}px`, width: `${picked.offsetWidth}px`, height: `${picked.offsetHeight}px` };
      if ("glide" in row.dataset && glide.style.translate === next.translate && glide.style.width === next.width && glide.style.height === next.height) return;
      glide.toggleAttribute("data-slide", slide && slides.current);
      Object.assign(glide.style, next);
      row.dataset.glide = "";
      slides.current = true;
    };

    place(!row.querySelector(":focus-visible"));
    const observer = new ResizeObserver(() => place(false));
    for (const item of [row, ...row.children]) if (item !== glide) observer.observe(item);
    return () => observer.disconnect();
  }, [pick]);

  return <span ref={ref} aria-hidden="true" className="glide" data-pick={pick} />;
}
