// The landing's scroll entrances (DESIGN.md "Motion" 3 and 4): a row plays once a quarter of it is in view, a poster
// once 15% of it is; a first sliver below that doesn't spend the entrance. The hero's stills lean with the mouse (5).
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RevealRow, RevealStage, RevealWall } from "@/app/_landing/reveal";

type Seen = { target: Element; isIntersecting: boolean; intersectionRatio: number };
const observers: { callback: (entries: Seen[]) => void; threshold: unknown; unobserve: ReturnType<typeof vi.fn> }[] = [];

beforeEach(() => {
  observers.length = 0;
  document.documentElement.classList.add("mt-motion");
  vi.stubGlobal("IntersectionObserver", class {
    unobserve = vi.fn();
    constructor(callback: (entries: Seen[]) => void, options: { threshold: unknown }) {
      observers.push({ callback, threshold: options.threshold, unobserve: this.unobserve });
    }
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  document.documentElement.classList.remove("mt-motion");
  vi.unstubAllGlobals();
});

const seen = (target: Element, intersectionRatio: number): Seen => ({ target, isIntersecting: true, intersectionRatio });

test("a feature row plays only once a quarter of it is in view", () => {
  const { container } = render(<RevealRow className="land-feature">Row</RevealRow>);
  const row = container.querySelector("article")!;
  const [observer] = observers;
  expect(observer.threshold).toBe(0.25);

  act(() => observer.callback([seen(row, 0.08)]));
  expect(row.classList.contains("in")).toBe(false);
  expect(observer.unobserve).not.toHaveBeenCalled();

  act(() => observer.callback([seen(row, 0.25)]));
  expect(row.classList.contains("in")).toBe(true);
  expect(observer.unobserve).toHaveBeenCalledWith(row);
});

test("a wall poster plays only once 15% of it is in view; posters arriving together follow 45 ms apart", () => {
  const { container } = render(
    <RevealWall className="land-wall">
      <li>One</li>
      <li>Two</li>
      <li>Three</li>
    </RevealWall>,
  );
  const [one, two, three] = container.querySelectorAll("li");
  const [observer] = observers;
  expect(observer.threshold).toBe(0.15);

  act(() => observer.callback([seen(one, 0.05), seen(two, 0.4), seen(three, 0.15)]));
  expect(one.classList.contains("in")).toBe(false);
  expect([two, three].every((poster) => poster.classList.contains("in"))).toBe(true);
  expect([two, three].map((poster) => poster.style.getPropertyValue("--d"))).toEqual(["0ms", "45ms"]);
  expect(observer.unobserve).not.toHaveBeenCalledWith(one);

  act(() => observer.callback([seen(one, 0.2)]));
  expect(one.classList.contains("in")).toBe(true);
  expect(observer.unobserve).toHaveBeenCalledWith(one);
});

// ---------- The stills' lean ----------

let frames: FrameRequestCallback[] = [];
let clock = 0;

/** The hero with a still on each side of x = 500 (centres 200 and 800, y 300), and frames run by hand. */
function renderStage(reduced = false) {
  frames = [];
  clock = 1000;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames[id - 1] = () => {}; });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const view = render(
    <section className="land-hero">
      <RevealStage>
        <span className="land-shot" data-left="100" />
        <span className="land-shot" data-left="700" />
        <div className="land-hero-card" />
      </RevealStage>
    </section>,
  );
  const stills = [...view.container.querySelectorAll<HTMLElement>(".land-shot")];
  for (const still of stills) {
    Object.defineProperties(still, {
      offsetLeft: { value: Number(still.dataset.left) }, offsetWidth: { value: 200 },
      offsetTop: { value: 200 }, offsetHeight: { value: 200 },
    });
  }
  const hero = view.container.querySelector(".land-hero")!;
  const send = (type: string, x = 0, y = 0, pointerType = "mouse") =>
    hero.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), { pointerType }));
  return { ...view, stills, send, card: view.container.querySelector<HTMLElement>(".land-hero-card")! };
}

/** Runs frames until none is asked for; how many ran. */
function settle(most = 300) {
  let ran = 0;
  while (frames.length && ran < most) {
    const due = frames;
    frames = [];
    clock += 16;
    due.forEach((run) => run(clock));
    ran += 1;
  }
  return ran;
}

const lean = (still: HTMLElement) => ["--lean-x", "--lean-y"].map((name) => Number(still.style.getPropertyValue(name)));

test("each still eases round to face the mouse from its own place, then the frames stop", () => {
  const { stills: [left, right], send, card } = renderStage();
  send("pointermove", 500, 230);
  settle(1);
  expect(lean(left)[0]).toBeGreaterThan(0);
  expect(lean(left)[0]).toBeLessThan(0.1);

  expect(settle()).toBeLessThan(300);
  expect(lean(left)).toEqual([0.4286, -0.1]);
  expect(lean(right)).toEqual([-0.4286, -0.1]);
  expect(card.getAttribute("style")).toBeNull();

  send("pointermove", 5000, 300);
  settle();
  expect(lean(left)).toEqual([1, 0]);

  // Far off in a corner leans no further than far off to one side.
  send("pointermove", 5200, 5300);
  settle();
  expect(Math.hypot(...lean(left))).toBeCloseTo(1, 3);
});

test("the stills settle back when the mouse leaves the hero", () => {
  const { stills, send } = renderStage();
  send("pointermove", 500, 0);
  settle();
  send("pointerleave");
  expect(settle()).toBeLessThan(300);
  expect(stills.map(lean)).toEqual([[0, 0], [0, 0]]);
});

test("touch, a pen and reduced motion never lean the stills; nor does a stage that's gone", () => {
  const { stills, send, unmount } = renderStage();
  send("pointermove", 500, 0, "touch");
  send("pointermove", 500, 0, "pen");
  settle();
  expect(stills.map((still) => still.getAttribute("style"))).toEqual([null, null]);
  send("pointermove", 500, 0);
  unmount();
  settle();
  expect(stills.map((still) => still.getAttribute("style"))).toEqual([null, null]);

  const calm = renderStage(true);
  calm.send("pointermove", 500, 0);
  settle();
  expect(calm.stills.map((still) => still.getAttribute("style"))).toEqual([null, null]);
});
