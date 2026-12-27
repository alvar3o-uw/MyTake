// A success you can feel (DESIGN.md Motion): each plays once, on the element that holds what was saved.

const animates = (element: Element | null | undefined): element is Element =>
  !!element && typeof element.animate === "function";
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";

/** A saved card's score ring swells once while a ring of light leaves it. It starts as the panel is on its way out.
 *  Under reduced motion the light only fades, in place. */
export function pulseRing(ring: Element | null | undefined) {
  if (!animates(ring)) return;
  const still = reducedMotion();
  const delay = 120;
  if (!still) {
    ring.animate(
      [{ scale: 1 }, { scale: 1.16, offset: 0.35 }, { scale: 0.97, offset: 0.7 }, { scale: 1 }],
      { duration: 480, delay, easing: "ease-in-out" },
    );
  }
  ring.animate(
    [{ opacity: 0.9, scale: 1 }, { opacity: 0, scale: still ? 1 : 1.45 }],
    { duration: 650, delay, easing: EASE, pseudoElement: "::after" },
  );
}

/** A star that was just made the favourite pops. Under reduced motion its new colour is the cue. */
export function popStar(star: Element | null | undefined) {
  if (!animates(star) || reducedMotion()) return;
  star.animate(
    [{ scale: 0.6 }, { scale: 1.45, offset: 0.45 }, { scale: 0.92, offset: 0.75 }, { scale: 1 }],
    { duration: 400, easing: "ease-out" },
  );
}
