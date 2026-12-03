// The landing's scroll entrances (DESIGN.md "Motion" 3 and 4): a row plays once a quarter of it is in view, a poster
// once 15% of it is; a first sliver below that doesn't spend the entrance.
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RevealRow, RevealWall } from "@/app/_landing/reveal";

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
