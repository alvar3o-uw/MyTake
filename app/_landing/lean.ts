/** How far (px) the mouse is from a still's centre when the still leans all the way. */
const REACH = 700;
/** How quickly a still catches up with the mouse: about two thirds of the way every EASE ms. */
const EASE = 130;

/** Which way and how far a still leans for a mouse `x`, `y` px from its centre: never past 1 in any direction. */
const aimAt = (x: number, y: number) => {
  const reach = Math.max(REACH, Math.hypot(x, y));
  return { x: x / reach, y: y / reach };
};

/** The hero's stills turn to face the mouse from where each one sits, and settle back when it leaves the hero
 *  (DESIGN.md "Motion", landing 5). Writes --lean-x and --lean-y (-1 to 1) on each still; landing.css turns them into
 *  the lean. Frames run only while something still has to move. Returns the clean-up. */
export function leanStills(stage: HTMLElement) {
  const hero = stage.closest<HTMLElement>(".land-hero") ?? stage;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const stills = [...stage.querySelectorAll<HTMLElement>(":scope > .land-shot")].map((el) => ({ el, x: 0, y: 0 }));
  let mouse: { x: number; y: number } | null = null;
  let frame = 0;
  let last = 0;

  function step(now: number) {
    // The first frame after a rest has no frame before it to measure from; a long gap never makes the stills jump.
    const part = 1 - Math.exp(-(last ? Math.min(now - last, 50) : 16) / EASE);
    last = now;
    const box = mouse && stage.getBoundingClientRect();
    // Every read comes before the first write, so a frame lays the page out once. Offsets ignore the lean itself.
    const aims = stills.map(({ el }) => mouse && box ? aimAt(
      mouse.x - box.left - el.offsetLeft - el.offsetWidth / 2,
      mouse.y - box.top - el.offsetTop - el.offsetHeight / 2,
    ) : { x: 0, y: 0 });
    let moving = false;
    stills.forEach((still, n) => {
      const aim = aims[n];
      still.x += (aim.x - still.x) * part;
      still.y += (aim.y - still.y) * part;
      if (Math.abs(aim.x - still.x) + Math.abs(aim.y - still.y) < 0.002) Object.assign(still, aim);
      else moving = true;
      still.el.style.setProperty("--lean-x", still.x.toFixed(4));
      still.el.style.setProperty("--lean-y", still.y.toFixed(4));
    });
    frame = moving ? requestAnimationFrame(step) : 0;
    if (!moving) last = 0;
  }

  const wake = () => {
    if (!frame) frame = requestAnimationFrame(step);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || reduced.matches) return;
    mouse = { x: event.clientX, y: event.clientY };
    wake();
  };
  const leave = () => {
    if (!mouse) return;
    mouse = null;
    wake();
  };

  /** Reduced motion switched on mid-lean: at rest at once, with no old lean to come back to. */
  const calm = () => {
    if (!reduced.matches) return;
    cancelAnimationFrame(frame);
    frame = last = 0;
    mouse = null;
    for (const still of stills) {
      still.x = still.y = 0;
      still.el.style.removeProperty("--lean-x");
      still.el.style.removeProperty("--lean-y");
    }
  };

  reduced.addEventListener("change", calm);
  hero.addEventListener("pointermove", move);
  hero.addEventListener("pointerleave", leave);
  return () => {
    reduced.removeEventListener("change", calm);
    hero.removeEventListener("pointermove", move);
    hero.removeEventListener("pointerleave", leave);
    cancelAnimationFrame(frame);
  };
}
