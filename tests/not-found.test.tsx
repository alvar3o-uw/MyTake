// A missing page or a show you don't own: MyTake's own page, with the way back to the library.
import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import NotFound from "@/app/not-found";

test("not found says so in MyTake's frame and leads to the library", () => {
  render(<NotFound />);

  expect(screen.getByRole("heading", { level: 1, name: "Page Not Found" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Go to Your Library" }).getAttribute("href")).toBe("/library");
  const bar = screen.getByRole("banner");
  expect(within(bar).getByRole("link", { name: "MyTake, home" })).toBeTruthy();
  expect(within(bar).queryByRole("link", { name: "Sign In" })).toBeNull();
});
