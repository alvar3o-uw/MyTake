// The landing (AC1): the headline, line and Sign up render without the sample (it streams in after), the stage, the
// four feature pieces and the wall show the sample once it's in, TMDB down shows "Title unavailable right now", and
// nothing in the sample is a link, button or field. Titles, years and pictures are made up (no TMDB data in git).
import { act, render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { Landing } from "@/app/_landing/landing";
import type { LibraryItem } from "@/app/library/types";
import sampleLibrary from "@/fixtures/sample-library.json";

type Made = { name: string; year: number; medium: "Film" | "TV" | "Anime" };
// Keyed by the sample's TMDB ids: the landing places entries by id (the contract names which title goes where).
const madeUp: Record<number, Made> = {
  94605: { name: "Glass Orchard", year: 2021, medium: "TV" }, // stage: top right still
  1429: { name: "Iron Lantern", year: 2013, medium: "Anime" }, // status piece
  693134: { name: "Sand Meridian", year: 2024, medium: "Film" },
  209867: { name: "Willow Stop", year: 2023, medium: "Anime" }, // stage: bottom right still; status piece
  76341: { name: "Pebble Roof", year: 2015, medium: "Film" }, // stage: main still and the sample card
  26867: { name: "Moss Garden", year: 2005, medium: "Anime" }, // search piece
  666277: { name: "Copper Kite", year: 2023, medium: "Film" }, // rating piece
  976893: { name: "Quiet Tram", year: 2023, medium: "Film" }, // status piece
  95396: { name: "Paper Office", year: 2022, medium: "TV" }, // take piece
  126308: { name: "Harbor Bell", year: 2024, medium: "TV" }, // search piece (its still behind it)
  129: { name: "Lantern Bath", year: 2001, medium: "Anime" }, // stage: left still
  136315: { name: "Kitchen Fern", year: 2022, medium: "TV" },
};

const slug = (name: string) => name.toLowerCase().replace(/\W+/g, "-");
const poster = (name: string) => `https://image.tmdb.org/t/p/w500/${slug(name)}.jpg`;
const still = (name: string) => `https://image.tmdb.org/t/p/w1280/${slug(name)}-still.jpg`;

function sample(available = true): LibraryItem[] {
  const items = (sampleLibrary.entries as Omit<LibraryItem, "id" | "title">[]).map((entry) => {
    const { name, year, medium } = madeUp[entry.tmdbId];
    return {
      ...entry,
      id: `sample-${entry.mediaType}-${entry.tmdbId}`,
      title: available
        ? { mediaType: entry.mediaType, id: entry.tmdbId, name, isRomaji: false, year, medium,
          posterUrl: poster(name), stillUrl: still(name) }
        : null,
    };
  });
  // listSampleEntries() gives them A–Z; the landing keeps the order it's given.
  return available ? items.sort((a, b) => a.title!.name.localeCompare(b.title!.name)) : items;
}

async function renderLanding(items: LibraryItem[] | null) {
  await act(async () => {
    render(<Landing sample={items ? Promise.resolve(items) : new Promise<LibraryItem[]>(() => {})} />);
  });
}

const entry = (tmdbId: number) => sampleLibrary.entries.find((item) => item.tmdbId === tmdbId)!;
const wall = () => screen.getByRole("list", { name: "Sample library, read-only" });
const stage = () => screen.getByRole("figure", { name: /sample entry/i });
const piece = (heading: string) =>
  screen.getByRole("heading", { level: 2, name: heading }).closest("article")!.querySelector("figure")!;

test("the headline, its line and Sign up render while the sample library is still loading", async () => {
  await renderLanding(null);

  expect(screen.getByRole("heading", { level: 1, name: "Your take on what you watch." })).toBeTruthy();
  expect(screen.getByText(
    "One place to log films, TV and anime, each with a 0.0–10.0 rating and a short take of your own.",
  )).toBeTruthy();
  const hero = screen.getByRole("heading", { level: 1 }).parentElement!;
  expect(within(hero).getByRole("link", { name: "Sign up" }).getAttribute("href")).toBe("/sign-up");
  expect(within(hero).getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
  for (const heading of ["Search", "Status", "Rating", "Take"]) {
    expect(screen.getByRole("heading", { level: 2, name: heading })).toBeTruthy();
  }
  expect(screen.getByRole("heading", { level: 2, name: "Start your own library." })).toBeTruthy();

  // The sample streams in later: blank tiles hold its places, and no sample entry shows yet.
  expect(screen.queryByText("Sample")).toBeNull();
  expect(document.querySelectorAll("[aria-busy='true']").length).toBeGreaterThan(0);
  expect(document.querySelector("main img")).toBeNull();
});

test("once the sample is in, the stage shows four stills and the sample card wearing its score and take", async () => {
  const items = sample();
  await renderLanding(items);

  const hero = stage();
  const stills = [...hero.querySelectorAll("img")].filter((img) => img.src.endsWith("-still.jpg"));
  expect(stills.map((img) => img.getAttribute("src"))).toEqual(
    ["Pebble Roof", "Lantern Bath", "Glass Orchard", "Willow Stop"].map(still),
  );
  expect(stills.every((img) => img.getAttribute("alt") === "")).toBe(true);
  const card = within(hero).getByText("Pebble Roof").closest("article")!;
  expect(within(card).getByText("2015 · Film")).toBeTruthy();
  expect(within(card).getByText("Watched")).toBeTruthy();
  expect(within(card).getByText("10.0")).toBeTruthy();
  expect(within(card).getByText(entry(76341).take!)).toBeTruthy();
  expect(within(card).getByText("Sample")).toBeTruthy();
  expect(card.querySelector("img")?.getAttribute("src")).toBe(poster("Pebble Roof"));
});

test("the four feature rows show real library pieces from the sample, each tagged Sample", async () => {
  await renderLanding(sample());

  const search = piece("Search");
  const picture = within(search).getByRole("img", { name: /^Sample search for “sh”/ });
  expect(picture.getAttribute("aria-label")).toContain("Harbor Bell");
  expect(picture.getAttribute("aria-label")).toContain("Moss Garden");
  expect(within(search).getByText("sh")).toBeTruthy();
  expect(within(search).getAllByText("In library")).toHaveLength(2);
  expect(within(search).getByText("Watching")).toBeTruthy();
  expect(within(search).getByText("Watchlist")).toBeTruthy();
  expect(search.querySelector("img")?.getAttribute("src")).toBe(still("Harbor Bell"));
  expect(within(search).getByText("Sample")).toBeTruthy();

  const statuses = within(piece("Status")).getByRole("list", { name: "Sample entries, one in each status" });
  const trio = within(statuses).getAllByRole("listitem");
  expect(trio.map((item) => item.textContent)).toEqual([
    expect.stringContaining("Iron Lantern"), expect.stringContaining("Willow Stop"), expect.stringContaining("Quiet Tram"),
  ]);
  expect(within(trio[0]).getByText("Watched")).toBeTruthy();
  expect(within(trio[1]).getByText("Watching")).toBeTruthy();
  expect(within(trio[2]).getByText("Watchlist")).toBeTruthy();
  expect(within(trio[2]).getByText("Not rated")).toBeTruthy();
  expect(within(statuses).getAllByText("Sample")).toHaveLength(3);

  const rating = piece("Rating");
  expect(within(rating).getByText("Copper Kite")).toBeTruthy();
  expect(within(rating).getByText("8.7")).toBeTruthy();
  expect(within(rating).getByText(entry(666277).take!)).toBeTruthy();
  expect(within(rating).getByText("Sample")).toBeTruthy();

  const take = piece("Take");
  expect(within(take).getByText("Paper Office")).toBeTruthy();
  expect(within(take).getByText("9.1")).toBeTruthy();
  expect(within(take).getByText(entry(95396).take!)).toBeTruthy();
  expect(within(take).getByText("Sample")).toBeTruthy();
});

test("the wall shows all twelve sample entries in the order given, each tagged Sample, with status and score", async () => {
  const items = sample();
  await renderLanding(items);

  expect(screen.getByRole("heading", { level: 2, name: "Library" })).toBeTruthy();
  expect(screen.getByText("Sample entries · A–Z")).toBeTruthy();
  const tiles = within(wall()).getAllByRole("listitem");
  expect(tiles).toHaveLength(12);
  expect(tiles.map((tile) => items.find((item) => tile.textContent?.includes(item.title!.name))?.title?.name))
    .toEqual(items.map((item) => item.title!.name));
  for (const tile of tiles) expect(within(tile).getByText("Sample")).toBeTruthy();
  const pebble = tiles.find((tile) => tile.textContent?.includes("Pebble Roof"))!;
  expect(within(pebble).getByText("2015 · Film")).toBeTruthy();
  expect(within(pebble).getByText("Watched")).toBeTruthy();
  expect(within(pebble).getByText("10.0")).toBeTruthy();
  expect(pebble.querySelector("img")?.getAttribute("src")).toBe(poster("Pebble Roof"));
});

test("with TMDB down, sample entries read Title unavailable right now and keep status, rating and take", async () => {
  await renderLanding(sample(false));

  // Hero copy and Sign up as normal.
  expect(screen.getByRole("heading", { level: 1, name: "Your take on what you watch." })).toBeTruthy();
  expect(screen.getAllByRole("link", { name: "Sign up" }).length).toBeGreaterThan(0);

  const tiles = within(wall()).getAllByRole("listitem");
  expect(tiles).toHaveLength(12);
  for (const tile of tiles) {
    expect(within(tile).getByText("Title unavailable right now")).toBeTruthy();
    expect(tile.querySelector("img")).toBeNull();
  }
  expect(within(tiles[4]).getByText("Watched")).toBeTruthy(); // Mad Max's row in the fixture's order
  expect(within(tiles[4]).getByText("10.0")).toBeTruthy();

  // Blank stills and posters; the sample card keeps its status, score and take.
  const hero = stage();
  expect(hero.querySelector("img")).toBeNull();
  expect(within(hero).getByText("Title unavailable right now")).toBeTruthy();
  expect(within(hero).getByText("10.0")).toBeTruthy();
  expect(within(hero).getByText(entry(76341).take!)).toBeTruthy();
  expect(within(piece("Take")).getByText(entry(95396).take!)).toBeTruthy();
  expect(document.querySelector("main img")).toBeNull();
});

test("nothing in the sample is a link, button or field", async () => {
  await renderLanding(sample());

  const regions = [stage(), ...["Search", "Status", "Rating", "Take"].map(piece), wall()];
  for (const region of regions) {
    expect(region.querySelectorAll("a, button, input, select, textarea, [tabindex], [contenteditable]")).toHaveLength(0);
    for (const role of ["link", "button", "textbox", "combobox", "searchbox", "option"]) {
      expect(within(region).queryAllByRole(role)).toHaveLength(0);
    }
  }
});
