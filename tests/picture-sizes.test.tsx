// Pictures sized for the screen: every TMDB picture offers TMDB's own sizes and says how wide it's shown, the largest
// stays as `src`, and pictures below the first screen wait. Titles and pictures are made up (no TMDB data in git).
import { act, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { Landing } from "@/app/_landing/landing";
import { Poster } from "@/app/library/badges";
import type { LibraryItem } from "@/app/library/types";
import sampleLibrary from "@/fixtures/sample-library.json";
import { copperKite, renderLibrary } from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

const at = (size: string, file: string) => `https://image.tmdb.org/t/p/${size}/${file}.jpg`;
const posterSet = (file: string) =>
  [154, 185, 342, 500].map((width) => `${at(`w${width}`, file)} ${width}w`).join(", ");
const stillSet = (file: string) =>
  [300, 780, 1280].map((width) => `${at(`w${width}`, file)} ${width}w`).join(", ");

test("a poster offers TMDB's sizes, says how wide it's shown, and keeps the largest as its src", () => {
  render(<Poster url={at("w500", "kite")} sizes="40px" />);
  const image = document.querySelector("img")!;
  expect(image.getAttribute("src")).toBe(at("w500", "kite"));
  expect(image.getAttribute("srcset")).toBe(posterSet("kite"));
  expect(image.getAttribute("sizes")).toBe("40px");
});

test("the library loads its first posters at once and the rest as they come near", async () => {
  const items = Array.from({ length: 24 }, (_, index): LibraryItem => ({
    ...copperKite, id: `0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0b${String(index).padStart(2, "0")}`,
  }));
  await renderLibrary(items);
  const images = [...screen.getByRole("list", { name: "Your library" }).querySelectorAll("img")];
  expect(images).toHaveLength(24);
  expect(images.map((image) => image.getAttribute("loading")))
    .toEqual([...Array(6).fill(null), ...Array(18).fill("lazy")]);
  for (const image of images) {
    expect(image.getAttribute("srcset")).toBe(posterSet("painted-lantern"));
    expect(image.getAttribute("sizes")).toMatch(/39vw.*132px$/);
  }
});

test("the landing's pictures offer TMDB's sizes, and the still phones hide waits", async () => {
  const sample = sampleLibrary.entries.map((entry) => ({
    ...entry, id: `sample-${entry.tmdbId}`,
    title: { mediaType: entry.mediaType, id: entry.tmdbId, name: `Title ${entry.tmdbId}`, isRomaji: false, year: 2020,
      medium: "Film", posterUrl: at("w500", `poster-${entry.tmdbId}`), stillUrl: at("w1280", `still-${entry.tmdbId}`) },
  })) as LibraryItem[];
  await act(async () => { render(<Landing sample={Promise.resolve(sample)} />); });

  const images = [...document.querySelectorAll("main img")];
  for (const image of images) {
    const [, kind, id] = image.getAttribute("src")!.match(/(poster|still)-(\d+)\.jpg$/)!;
    expect(image.getAttribute("srcset")).toBe(kind === "still" ? stillSet(`still-${id}`) : posterSet(`poster-${id}`));
    expect(image.getAttribute("sizes")).toMatch(/\d(px|vw)$/);
  }
  const stage = screen.getByRole("figure", { name: /sample entry/i });
  const shots = [...within(stage).getByText("Sample").closest("figure")!.querySelectorAll("img.land-shot")];
  expect(shots.map((image) => image.getAttribute("loading"))).toEqual([null, null, "lazy", null]);
  expect(images.filter((image) => image.getAttribute("fetchpriority") === "high")).toEqual([shots[0]]);
});
