import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { LibraryControls } from "@/app/library/controls";
import type { LibraryQuery } from "@/lib/library-query";

const start: LibraryQuery = { medium: null, status: null, unrated: false, sort: "rating", page: 1 };

function Controls() {
  const [query, setQuery] = useState(start);
  return <LibraryControls query={query} onChange={setQuery} />;
}

const medium = () => screen.getByRole("group", { name: "Medium" });
const glide = () => medium().querySelector<HTMLElement>(".glide")!;

afterEach(() => vi.restoreAllMocks());

test("a row jsdom can't measure keeps the pick's own fill", () => {
  render(<Controls />);
  expect(medium()).not.toHaveProperty("dataset.glide");
  expect(glide().getAttribute("aria-hidden")).toBe("true");
});

// jsdom has no layout: 50px segments, side by side.
function layOut() {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(50);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(36);
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(4);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return 4 + 50 * [...(this.parentElement?.children ?? [])].indexOf(this);
  });
}

// jsdom calls every focused button :focus-visible, whichever device focused it.
function focusVisible(keyboard: boolean) {
  const query = Element.prototype.querySelector;
  vi.spyOn(Element.prototype, "querySelector").mockImplementation(function (this: Element, selector: string) {
    if (selector === ":focus-visible") return keyboard ? document.activeElement : null;
    return query.call(this, selector);
  });
}

test("placed without a slide on load, then slides to a clicked pick", async () => {
  layOut();
  render(<Controls />);
  expect(medium().dataset.glide).toBe("");
  expect(glide().style.translate).toBe("4px 4px");
  expect(glide().hasAttribute("data-slide")).toBe(false);

  focusVisible(false);
  await userEvent.click(screen.getByRole("button", { name: "Anime" }));
  expect(glide().style.translate).toBe("154px 4px");
  expect(glide().hasAttribute("data-slide")).toBe(true);
});

test("a pick made from the keyboard moves at once", async () => {
  layOut();
  render(<Controls />);
  await userEvent.tab();
  focusVisible(true);
  await userEvent.keyboard("{ArrowRight}{Enter}");
  expect(glide().style.translate).toBe("54px 4px");
  expect(glide().hasAttribute("data-slide")).toBe(false);
});
