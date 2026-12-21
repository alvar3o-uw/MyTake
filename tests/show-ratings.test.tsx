// F6 slice 4: the show page's Seasons | Ratings switch (AC16), the ratings table (AC9, AC10, AC14), the shared rating
// input from a cell and from an episode row (AC15), the favourite stars, the untick confirm (AC4), the tie prompt
// (AC7), the Watchlist confirm's new counts (AC8), the library card lines (AC11) and the 3 s refusal fade (AC12).
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  loadShowSeasonAction, rateEpisodeAction, rateSeasonAction, saveShowEditsAction, setFavouriteEpisodeAction,
  setFavouriteSeasonAction, setShowStatusAction, untickEpisodeAction, untickFromHereAction,
} from "@/app/actions/entries";
import { EntryBody } from "@/app/library/badges";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem } from "@/app/library/types";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";
import { libraryView, paperMaze } from "./library-fixtures";
import { episode, finished, seasonFetchedAt, seasonOne, seasonTwo, SHOW_ID, tmdbDown, watching, watchlist, seasonReadFields } from "./show-fixtures";

vi.mock("@/app/actions/entries", () => ({
  tickEpisodeAction: vi.fn(), untickEpisodeAction: vi.fn(), tickUpToHereAction: vi.fn(), untickFromHereAction: vi.fn(),
  tickUpToSeasonAction: vi.fn(), markSeasonWatchedAction: vi.fn(), rateSeasonAction: vi.fn(), updateEntryAction: vi.fn(),
  setShowStatusAction: vi.fn(), loadShowSeasonAction: vi.fn(), saveEntryFieldAction: vi.fn(), addEntryAction: vi.fn(),
  deleteEntryAction: vi.fn(), rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(),
  setFavouriteSeasonAction: vi.fn(), saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const rateEpisode = vi.mocked(rateEpisodeAction);
const favouriteEpisode = vi.mocked(setFavouriteEpisodeAction);
const favouriteSeason = vi.mocked(setFavouriteSeasonAction);
const rateSeason = vi.mocked(rateSeasonAction);
const untick = vi.mocked(untickEpisodeAction);
const untickFrom = vi.mocked(untickFromHereAction);
const setStatus = vi.mocked(setShowStatusAction);
const loadSeason = vi.mocked(loadShowSeasonAction);
const saveShow = vi.mocked(saveShowEditsAction);

beforeEach(() => {
  for (const action of [rateEpisode, favouriteEpisode, favouriteSeason, rateSeason, untick, untickFrom, setStatus, loadSeason, saveShow]) {
    action.mockReset();
  }
});

const held = <T,>() => {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => { settle = resolve; });
  return { promise, settle };
};

// A saved write: the server's entry after it, its progress revision past the page's (1).
const entry = (fields: Record<string, unknown> = {}) => ({
  id: SHOW_ID, userId: "u1", headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, mediaType: "tv" as const, tmdbId: 98124002, status: "watching" as const, rating: 91,
  take: "Office satire that turns into a thriller.", progressRevision: 2, createdAt: new Date(), updatedAt: new Date(),
  sweepNewSeason: null, ...fields,
});
const favourites = (episodeId: number | null, seasonId: number | null) => ({
  favouriteEpisodeTmdbId: episodeId, favouriteSeasonTmdbId: seasonId,
});

// S1E1 8.2, S1E2 7.4, S1E3 ticked and unrated; S2E1 9.6 (the favourite episode), S2E2 ticked and unrated, S2E3 aired
// and unticked, S2E4 not aired. Season 1 (8.8) is the favourite season.
const rate = <E extends { rating: number | null }>(one: E, rating: number | null) => ({ ...one, rating });
const ratedOne = [rate(seasonOne[0], 82), rate(seasonOne[1], 74), seasonOne[2]];
const ratedTwo = [rate(seasonTwo[0], 96), ...seasonTwo.slice(1)];
const cell = (one: (typeof seasonOne)[number]) => one.rating !== null
  ? { tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, state: "rated" as const, rating: one.rating }
  : { tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, state: one.aired ? "unrated" as const : "unaired" as const, rating: null };
const rated: ShowView = {
  ...watching,
  openSeason: { ...watching.openSeason!, episodes: ratedTwo },
  ratingsGrid: {
    source: "catalogue",
    columns: [
      { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells: ratedOne.map(cell) },
      { seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, cells: ratedTwo.map(cell) },
    ],
    favouriteEpisode: { tmdbEpisodeId: ratedTwo[0].id, seasonNumber: 2, episodeNumber: 1, name: "Second Draft" },
    favouriteSeason: { tmdbSeasonId: 701, seasonNumber: 1 },
  },
};

const seasonOneRead = { ...seasonReadFields, seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 1, episodes: ratedOne };

async function renderShow(show: ShowView) {
  const user = userEvent.setup();
  const view = await act(async () => render(<ShowScreen show={show} />));
  return { user, ...view };
}

const tab = (name: string) => screen.getByRole("tab", { name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const table = () => screen.getByRole("table", { name: "Episode Ratings" });

async function openRatings(show: ShowView = rated) {
  const view = await renderShow(show);
  await view.user.click(tab("Ratings"));
  return view;
}

// ---------- AC16: the switch ----------

test("AC16 Seasons is selected first, the switch sits above Watched Up to, and arrow keys switch at once", async () => {
  const { user } = await renderShow(rated);

  const list = screen.getByRole("tablist", { name: "Show view" });
  expect(tab("Seasons").getAttribute("aria-selected")).toBe("true");
  expect(tab("Ratings").getAttribute("aria-selected")).toBe("false");
  const progress = screen.getByRole("heading", { level: 2, name: "Watched Up to S2E2" });
  expect(list.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("button", { name: "Season 2" })).toBeTruthy();

  tab("Seasons").focus();
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(tab("Ratings"));
  expect(tab("Ratings").getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("heading", { level: 2, name: "Episode Ratings" })).toBeTruthy();
  // The progress block stays in both views; the season cards leave with Seasons.
  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to S2E2" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Season 2" })).toBeNull();

  await user.keyboard("{ArrowLeft}");
  expect(tab("Seasons").getAttribute("aria-selected")).toBe("true");
});

test("AC16 Next from the Ratings view goes back to Seasons and its row", async () => {
  const { user } = await openRatings();
  await user.click(button("Next: S2E3 Attic Window"));
  expect(tab("Seasons").getAttribute("aria-selected")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "S2E3 · Attic Window" })));
});

// ---------- AC9: the table ----------

test("AC9 seasons are columns and episodes rows: rated figures in their bands, dashes, dim unaired slots, stars", async () => {
  await openRatings();

  expect(screen.getByText("3 of 6 aired episodes rated")).toBeTruthy();
  const grid = table();
  const headers = within(grid).getAllByRole("columnheader").map((one) => one.textContent);
  expect(headers).toEqual(["Ep", "S1, favourite seasonSeason 8.8", "S2Not rated"]);
  expect(within(grid).getAllByRole("rowheader").map((one) => one.textContent)).toEqual(["E1", "E2", "E3", "E4"]);

  const figure = button("S1E1, 8.2");
  expect(figure.textContent).toBe("8.2");
  expect(figure.getAttribute("data-band")).toBe("4");
  expect(button("S1E2, 7.4").getAttribute("data-band")).toBe("3");
  expect(button("S2E1, 9.6, favourite episode").getAttribute("data-band")).toBe("5");
  expect(button("S1E3, not rated").textContent).toBe("–");
  expect(button("S2E3, not rated")).toBeTruthy();
  // S2E4 hasn't aired, and S1 has no fourth episode: empty slots, not controls.
  expect(noButton(/^S2E4/)).toBeNull();
  expect(noButton(/^S1E4/)).toBeNull();
  const rows = within(grid).getAllByRole("row");
  expect(within(rows[4]).getAllByRole("cell").every((one) => one.querySelector("button") === null)).toBe(true);

  const legend = screen.getByRole("list", { name: "Rating bands" });
  expect(within(legend).getAllByRole("listitem").map((one) => one.textContent))
    .toEqual(["Under 5", "5–6.9", "7–7.9", "8–8.9", "9–10", "Favourite"]);
});

test("AC9 bands by score: under 5, 5–6.9, 7–7.9, 8–8.9, 9–10", async () => {
  const scores = [0, 49, 50, 69, 70, 79, 80, 89, 90, 100];
  const cells = scores.map((rating, index) => ({ tmdbEpisodeId: 5000 + index, episodeNumber: index + 1, state: "rated" as const, rating }));
  await openRatings({
    ...rated,
    ratingsGrid: { ...rated.ratingsGrid, columns: [{ seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells }] },
  });
  expect(scores.map((rating, index) => button(new RegExp(`^S1E${index + 1}, `)).getAttribute("data-band")))
    .toEqual(["1", "1", "2", "2", "3", "3", "4", "4", "5", "5"]);
  expect(button("S1E10, 10.0").textContent).toBe("10.0");
});

test("AC9 a season over 25 episodes wraps into columns of 25 with rows by position; an unavailable list says so", async () => {
  const cells = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => ({
    tmdbEpisodeId: 9000 + first + index, episodeNumber: first + index, state: "unrated" as const, rating: null,
  }));
  await openRatings({
    ...rated,
    seasons: [{ ...watching.seasons[0], episodeCount: 60, airedCount: 60 }, watching.seasons[1]],
    ratingsGrid: {
      ...rated.ratingsGrid,
      columns: [
        { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells: cells(1, 25) },
        { seasonNumber: 1, firstEpisodeNumber: 26, unavailable: false, cells: cells(26, 50) },
        { seasonNumber: 1, firstEpisodeNumber: 51, unavailable: false, cells: cells(51, 60) },
        { seasonNumber: 2, firstEpisodeNumber: 1, unavailable: true, cells: [] },
      ],
    },
  });
  const headers = within(table()).getAllByRole("columnheader").map((one) => one.textContent);
  expect(headers[1]).toMatch(/^S1 · 1–25/);
  expect(headers[2]).toBe("S1 · 26–50");
  expect(headers[3]).toBe("S1 · 51–60");
  expect(headers[4]).toBe("S2List unavailable");
  const rowHeaders = within(table()).getAllByRole("rowheader");
  expect(rowHeaders).toHaveLength(25);
  expect(rowHeaders[0].textContent).toBe("1");
  expect(button("S1E26, not rated")).toBeTruthy();
  expect(button("S1E60, not rated")).toBeTruthy();
});

test("AC9 continuing numbering: a season from E63 over 3 columns and one from E137 keep their season line and star", async () => {
  const cells = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => ({
    tmdbEpisodeId: 9000 + first + index, episodeNumber: first + index, state: "unrated" as const, rating: null,
  }));
  await openRatings({
    ...rated,
    seasons: [
      { ...watching.seasons[0], seasonNumber: 1, episodeCount: 62, airedCount: 62 },
      { ...watching.seasons[1], seasonNumber: 2, episodeCount: 74, airedCount: 74, rating: 84 },
      { ...watching.seasons[2], seasonNumber: 3, episodeCount: 12, airedCount: 12, aired: true, rating: null },
    ],
    ratingsGrid: {
      ...rated.ratingsGrid,
      favouriteSeason: { tmdbSeasonId: 702, seasonNumber: 2 },
      columns: [
        { seasonNumber: 2, firstEpisodeNumber: 63, unavailable: false, cells: cells(63, 87) },
        { seasonNumber: 2, firstEpisodeNumber: 88, unavailable: false, cells: cells(88, 112) },
        { seasonNumber: 2, firstEpisodeNumber: 113, unavailable: false, cells: cells(113, 136) },
        { seasonNumber: 3, firstEpisodeNumber: 137, unavailable: false, cells: cells(137, 148) },
      ],
    },
  });
  const headers = within(table()).getAllByRole("columnheader").map((one) => one.textContent);
  expect(headers.slice(1)).toEqual([
    "S2 · 63–87, favourite seasonSeason 8.4", "S2 · 88–112", "S2 · 113–136", "S3 · 137–148Not rated",
  ]);
  const rowHeaders = within(table()).getAllByRole("rowheader");
  expect(rowHeaders).toHaveLength(25);
  expect(rowHeaders[0].textContent).toBe("1");
  // Row 1 holds each column's first episode.
  const firstRow = within(table()).getAllByRole("row")[1];
  expect(within(firstRow).getAllByRole("button").map((one) => one.getAttribute("aria-label")))
    .toEqual(["S2E63, not rated", "S2E88, not rated", "S2E113, not rated", "S3E137, not rated"]);
});

// ---------- the rating input (AC15, AC16) ----------

test("a cell opens the rating input: its episode, the box focused, Save pending, then the cell and its Seasons row", async () => {
  const save = held<Awaited<ReturnType<typeof rateEpisodeAction>>>();
  rateEpisode.mockReturnValueOnce(save.promise);
  const { user } = await openRatings();

  await user.click(button("S2E3, not rated"));
  const popup = screen.getByRole("dialog", { name: "S2E3 · Attic Window" });
  const box = within(popup).getByRole("textbox", { name: "S2E3 Rating" }) as HTMLInputElement;
  expect(document.activeElement).toBe(box);
  expect(box.getAttribute("inputmode")).toBe("decimal");
  expect(within(popup).getByText("0.0–10.0")).toBeTruthy();
  expect(within(popup).queryByRole("button", { name: "Clear" })).toBeNull(); // only when rated

  await user.type(box, "8,5{Enter}");
  expect(Object.fromEntries(rateEpisode.mock.calls[0][0])).toEqual({
    id: SHOW_ID, seasonNumber: "2", tmdbEpisodeId: String(seasonTwo[2].id), rating: "8.5",
  });
  // Pending: the box locked with its value, the cell keeps its old figure until the save is in.
  expect(box.readOnly).toBe(true);
  expect(box.value).toBe("8,5");
  expect(within(popup).getByRole("button", { name: "Save" }).getAttribute("aria-busy")).toBe("true");
  expect(button("S2E3, not rated")).toBeTruthy();

  await act(async () => save.settle({ ok: true, entry: entry({ progressRevision: 2 }) }));
  expect(screen.queryByRole("dialog")).toBeNull();
  const saved = button("S2E3, 8.5");
  expect(saved.getAttribute("data-band")).toBe("4");
  await waitFor(() => expect(document.activeElement).toBe(saved));
  expect(screen.getByText("4 of 6 aired episodes rated")).toBeTruthy();

  // Rating an unticked episode ticked it; Seasons shows the tick and the figure.
  await user.click(tab("Seasons"));
  expect((screen.getByRole("checkbox", { name: "S2E3 · Attic Window" }) as HTMLInputElement).checked).toBe(true);
  expect(button("S2E3 Rating, 8.5. Edit Rating")).toBeTruthy();
});

test("a failed save keeps the input open with its value and the fix; bad input says the range; Escape returns focus", async () => {
  rateEpisode.mockRejectedValueOnce(new Error("offline"));
  loadSeason.mockResolvedValue(seasonOneRead);
  const { user } = await openRatings();

  await user.click(button("S1E1, 8.2"));
  // Season 1 wasn't read yet: the input reads it for the episode's name.
  const popup = await screen.findByRole("dialog", { name: "S1E1 · Pilot Light" });
  expect(loadSeason).toHaveBeenCalledWith(SHOW_ID, 1);
  const box = within(popup).getByRole("textbox", { name: "S1E1 Rating" }) as HTMLInputElement;
  expect(box.value).toBe("8.2");
  await user.clear(box);
  await user.type(box, "11{Enter}");
  expect(within(popup).getByRole("alert").textContent).toBe("Use 0.0 to 10.0 with one decimal");
  expect(rateEpisode).not.toHaveBeenCalled();

  await user.clear(box);
  await user.type(box, "7.0{Enter}");
  expect(await within(popup).findByText("Couldn't save. Check your connection and try again.")).toBeTruthy();
  expect(box.value).toBe("7.0");
  expect(button("S1E1, 8.2")).toBeTruthy();

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(button("S1E1, 8.2")));
});

test("Clear removes the rating and keeps the tick; the favourite star toggles the episode on and off", async () => {
  rateEpisode.mockResolvedValueOnce({ ok: true, entry: entry({ progressRevision: 4 }) });
  favouriteEpisode.mockResolvedValueOnce({ ok: true, entry: { ...entry({ progressRevision: 3 }), ...favourites(seasonOne[0].id, 701) } as never });
  favouriteEpisode.mockResolvedValueOnce({ ok: true, entry: { ...entry({ progressRevision: 5 }), ...favourites(null, 701) } as never });
  loadSeason.mockResolvedValue(seasonOneRead);
  const { user } = await openRatings();

  await user.click(button("S1E1, 8.2"));
  let popup = await screen.findByRole("dialog", { name: "S1E1 · Pilot Light" });
  let star = within(popup).getByRole("button", { name: "Favourite Episode" });
  expect(star.getAttribute("aria-pressed")).toBe("false");
  await user.click(star);
  expect(Object.fromEntries(favouriteEpisode.mock.calls[0][0])).toEqual({
    id: SHOW_ID, seasonNumber: "1", tmdbEpisodeId: String(seasonOne[0].id),
  });
  await waitFor(() => expect(star.getAttribute("aria-pressed")).toBe("true"));
  // One favourite episode per show: S2E1 lost its star.
  expect(button("S2E1, 9.6")).toBeTruthy();

  popup = screen.getByRole("dialog", { name: "S1E1 · Pilot Light" });
  await user.click(within(popup).getByRole("button", { name: "Clear" }));
  expect(Object.fromEntries(rateEpisode.mock.calls[0][0])).toMatchObject({ tmdbEpisodeId: String(seasonOne[0].id), rating: "" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(button("S1E1, not rated, favourite episode")).toBeTruthy();

  // Starring again removes it.
  await user.click(button("S1E1, not rated, favourite episode"));
  popup = await screen.findByRole("dialog", { name: "S1E1 · Pilot Light" });
  star = within(popup).getByRole("button", { name: "Favourite Episode" });
  expect(star.getAttribute("aria-pressed")).toBe("true");
  await user.click(star);
  await waitFor(() => expect(star.getAttribute("aria-pressed")).toBe("false"));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(button("S1E1, not rated")).toBeTruthy();

  // The tick stays.
  await user.click(tab("Seasons"));
  await user.click(button("Season 1"));
  expect((await screen.findByRole("checkbox", { name: "S1E1 · Pilot Light" }) as HTMLInputElement).checked).toBe(true);
  expect(noButton(/^S1E1 Rating/)).toBeNull();
});

test("a held Clear is busy on Clear (label kept, spinner after 200ms), Save is only locked, the cell keeps its figure", async () => {
  const clear = held<Awaited<ReturnType<typeof rateEpisodeAction>>>();
  rateEpisode.mockReturnValueOnce(clear.promise);
  loadSeason.mockResolvedValue(seasonOneRead);
  const { user } = await openRatings();

  await user.click(button("S1E1, 8.2"));
  const popup = await screen.findByRole("dialog", { name: "S1E1 · Pilot Light" });
  const clearButton = within(popup).getByRole("button", { name: "Clear" }) as HTMLButtonElement;
  const saveButton = within(popup).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  await user.click(clearButton);
  expect(clearButton.getAttribute("aria-busy")).toBe("true");
  expect(clearButton.textContent).toBe("Clear");
  expect(saveButton.hasAttribute("aria-busy")).toBe(false);
  expect(saveButton.disabled).toBe(true);
  await waitFor(() => expect(clearButton.querySelector('[data-slot="spinner"]')).toBeTruthy(), { timeout: 1000 });
  expect(saveButton.querySelector('[data-slot="spinner"]')).toBeNull();
  expect(button("S1E1, 8.2")).toBeTruthy();

  await act(async () => clear.settle({ ok: true, entry: entry({ progressRevision: 2 }) }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("S1E1, not rated")).toBeTruthy();
});

test("AC15 a rating cleared in the table stays cleared when a season read from before the save arrives late", async () => {
  // Opening the input starts Season 1's read; it was taken at revision 2, before the clear (3), and still carries 8.2.
  const season = held<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValueOnce(season.promise);
  rateEpisode.mockResolvedValueOnce({ ok: true, entry: entry({ progressRevision: 3 }) });
  const { user, rerender } = await openRatings();

  await user.click(button("S1E1, 8.2"));
  expect(loadSeason).toHaveBeenCalledWith(SHOW_ID, 1);
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear" }));
  await waitFor(() => expect(button("S1E1, not rated")).toBeTruthy());

  // The refreshed page (revision 3) is in, then the old read lands.
  const refreshed: ShowView = {
    ...rated,
    header: { ...rated.header, progressRevision: 3 },
    ratingsGrid: { ...rated.ratingsGrid, columns: [
      { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells: [rate(ratedOne[0], null), ratedOne[1], ratedOne[2]].map(cell) },
      rated.ratingsGrid.columns[1],
    ] },
  };
  await act(async () => rerender(<ShowScreen show={refreshed} />));
  await act(async () => season.settle({ ...seasonReadFields, seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 2, episodes: ratedOne }));

  expect(button("S1E1, not rated")).toBeTruthy();
  await user.click(tab("Seasons"));
  await user.click(button("Season 1"));
  expect((screen.getByRole("checkbox", { name: "S1E1 · Pilot Light" }) as HTMLInputElement).checked).toBe(true);
  expect(noButton(/^S1E1 Rating/)).toBeNull();
  expect(button("S1E2 Rating, 7.4. Edit Rating")).toBeTruthy();
  await user.click(tab("Ratings"));
  expect(button("S1E1, not rated")).toBeTruthy();
});

test("AC15 a newer season read shows a rating saved in another tab in both views", async () => {
  loadSeason.mockResolvedValue({ ...seasonReadFields,
    seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 4,
    episodes: [ratedOne[0], ratedOne[1], rate(seasonOne[2], 55)],
  });
  const { user } = await renderShow(rated);
  await user.click(button("Season 1"));
  expect(await screen.findByRole("button", { name: "S1E3 Rating, 5.5. Edit Rating" })).toBeTruthy();
  await user.click(tab("Ratings"));
  expect(button("S1E3, 5.5").getAttribute("data-band")).toBe("2");
});

test("an episode row opens the same input: Rate on an unrated row, the figure on a rated one", async () => {
  rateEpisode.mockResolvedValueOnce({ ok: true, entry: entry() });
  const { user } = await renderShow(rated);

  const figure = button("S2E1 Rating, 9.6. Edit Rating");
  expect(figure.textContent).toBe("9.6");
  expect(figure.getAttribute("data-band")).toBe("5");
  expect(noButton("Rate S2E1")).toBeNull();
  expect(noButton("Rate S2E4")).toBeNull(); // not aired

  await user.click(button("Rate S2E2"));
  const popup = screen.getByRole("dialog", { name: "S2E2 · Crease" });
  await user.type(within(popup).getByRole("textbox", { name: "S2E2 Rating" }), "6.1{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(button("S2E2 Rating, 6.1. Edit Rating")).toBeTruthy();
  await user.click(tab("Ratings"));
  expect(button("S2E2, 6.1")).toBeTruthy();
});

test("on touch the row's \"⋯\" menu offers Rate, which opens the same input over the \"⋯\" and hands focus back", async () => {
  const original = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...original(query), matches: query.includes("hover: none") || query.includes("min-width") });
  onTestFinished(() => { window.matchMedia = original; });
  const { user } = await renderShow(rated);

  expect(noButton("Rate S2E3")).toBeNull(); // no inline actions on touch
  const more = button("S2E3 Actions");
  await user.click(more);
  const menu = await screen.findByRole("menu");
  expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Tick Up to Here", "Rate"]);
  await user.click(within(menu).getByRole("menuitem", { name: "Rate" }));
  const popup = await screen.findByRole("dialog", { name: "S2E3 · Attic Window" });
  await waitFor(() => expect(document.activeElement).toBe(within(popup).getByRole("textbox", { name: "S2E3 Rating" })));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(more));
});

test("AC16 a row's figure: Escape and a keyboard Clear both leave focus on the row's rating control", async () => {
  rateEpisode.mockResolvedValueOnce({ ok: true, entry: entry() });
  const { user } = await renderShow(rated);

  const figure = button("S2E1 Rating, 9.6. Edit Rating");
  figure.focus();
  await user.keyboard("{Enter}");
  let popup = await screen.findByRole("dialog", { name: "S2E1 · Second Draft" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(figure));

  await user.keyboard("{Enter}");
  popup = await screen.findByRole("dialog", { name: "S2E1 · Second Draft" });
  within(popup).getByRole("button", { name: "Clear" }).focus();
  await user.keyboard("{Enter}");
  expect(Object.fromEntries(rateEpisode.mock.calls[0][0])).toMatchObject({ tmdbEpisodeId: String(ratedTwo[0].id), rating: "" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // The figure left with its rating: focus goes to the row's Rate that replaced it.
  await waitFor(() => expect(document.activeElement).toBe(button("Rate S2E1")));
});

test("the season header's star sets the favourite season; on Watchlist neither it nor Rate shows", async () => {
  favouriteSeason.mockResolvedValueOnce({ ok: true, entry: { ...entry(), ...favourites(ratedTwo[0].id, 702) } as never });
  const { user, unmount } = await renderShow(rated);

  const star = button("Favourite Season 2");
  expect(star.getAttribute("aria-pressed")).toBe("false");
  expect(button("Favourite Season 1").getAttribute("aria-pressed")).toBe("true");
  expect(noButton("Favourite Season 3")).toBeNull(); // not aired
  await user.click(star);
  expect(Object.fromEntries(favouriteSeason.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "2", tmdbSeasonId: "702" });
  await waitFor(() => expect(star.getAttribute("aria-pressed")).toBe("true"));
  expect(button("Favourite Season 1").getAttribute("aria-pressed")).toBe("false");
  unmount();

  await renderShow(watchlist);
  expect(noButton(/Favourite Season/)).toBeNull();
  expect(noButton(/^Rate S1E/)).toBeNull();
});

// ---------- AC10, AC14: read-only tables ----------

test("AC10 Watchlist: the table read-only with its note", async () => {
  const cells = seasonOne.map((one) => ({ tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, state: "unrated" as const, rating: null }));
  await openRatings({
    ...watchlist,
    ratingsGrid: { ...watchlist.ratingsGrid, columns: [{ seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells }] },
  });
  expect(screen.getByText("Start Watching to rate episodes.")).toBeTruthy();
  expect(within(table()).queryAllByRole("button")).toHaveLength(0);
  expect(within(table()).getByLabelText("S1E1, not rated")).toBeTruthy();
});

test("AC14 TMDB down: your ratings by their copied numbers, read-only, starring off", async () => {
  await openRatings({
    ...tmdbDown,
    ratingsGrid: {
      ...tmdbDown.ratingsGrid, source: "copies",
      columns: [{ seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells: [
        { tmdbEpisodeId: seasonOne[0].id, episodeNumber: 1, state: "rated", rating: 82 },
        { tmdbEpisodeId: seasonOne[2].id, episodeNumber: 3, state: "rated", rating: 91 },
      ] }],
    },
  });
  expect(screen.getByText("Ratings are read-only while the episode list is unavailable.")).toBeTruthy();
  expect(within(table()).queryAllByRole("button")).toHaveLength(0);
  expect(within(table()).getByLabelText("S1E3, 9.1").textContent).toBe("9.1");
  expect(screen.getByText("2 episodes rated")).toBeTruthy();
});

// ---------- AC4: the untick confirm ----------

const confirmation = { id: SHOW_ID, seasonNumber: 2, tmdbEpisodeId: ratedTwo[0].id, operation: "untick" as const, progressRevision: 1, tickIds: ["t1"] };

test("AC4 unticking a rated episode asks first, Cancel keeps both, Untick sends the server's confirmation", async () => {
  untick.mockResolvedValueOnce({ ok: false, error: "confirm-needed", confirmation, episodeLabel: "S2E1", rating: 96 });
  const { user } = await renderShow(rated);
  const box = screen.getByRole("checkbox", { name: "S2E1 · Second Draft" }) as HTMLInputElement;

  await user.click(box);
  let dialog = await screen.findByRole("alertdialog", { name: "Untick S2E1?" });
  expect(within(dialog).getByText("Its rating 9.6 goes too.")).toBeTruthy();
  expect(box.checked).toBe(true); // a rated episode isn't unticked before the answer
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(box.checked).toBe(true);
  expect(untick).toHaveBeenCalledTimes(1);

  untick.mockReset();
  untick.mockResolvedValueOnce({ ok: false, error: "confirm-needed", confirmation, episodeLabel: "S2E1", rating: 96 });
  untick.mockResolvedValueOnce({ ok: false, error: "confirm-needed", confirmation: { ...confirmation, progressRevision: 2 }, episodeLabel: "S2E1", rating: 90 });
  untick.mockResolvedValueOnce({ ok: true, entry: entry({ progressRevision: 3 }) });
  await user.click(box);
  dialog = await screen.findByRole("alertdialog", { name: "Untick S2E1?" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 450))); // the confirm arms after 400 ms
  await user.click(within(dialog).getByRole("button", { name: "Untick" }));
  expect(untick.mock.calls[1][1]).toEqual(confirmation);
  // Its rating changed in another tab meanwhile: the server asks again with the new text.
  expect(await screen.findByText("Its rating 9.0 goes too.")).toBeTruthy();
  dialog = screen.getByRole("alertdialog", { name: "Untick S2E1?" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
  await user.click(within(dialog).getByRole("button", { name: "Untick" }));
  expect(untick.mock.calls[2][1]).toEqual({ ...confirmation, progressRevision: 2 });
  await waitFor(() => expect(box.checked).toBe(false));
  await user.click(tab("Ratings"));
  expect(button("S2E1, not rated, favourite episode")).toBeTruthy();
});

test("AC4 Untick from Here over rated episodes counts them", async () => {
  untickFrom.mockResolvedValueOnce({
    ok: false, error: "confirm-needed", episodeRatingCount: 2,
    confirmation: { ...confirmation, seasonNumber: 1, tmdbEpisodeId: seasonOne[0].id, operation: "untick-from", tickIds: ["a", "b", "c", "d", "e"] },
  });
  const { user } = await renderShow(rated);
  await user.click(button("Untick from Here, S2E1"));
  const dialog = await screen.findByRole("alertdialog", { name: "Untick 5 episodes?" });
  expect(within(dialog).getByText("2 ratings go too.")).toBeTruthy();
});

test("AC10 a stale Untick confirmation reads Couldn't save without blaming the connection", async () => {
  untick.mockResolvedValueOnce({ ok: false, error: "confirm-needed", confirmation, episodeLabel: "S2E1", rating: 96 });
  untick.mockResolvedValueOnce({ ok: false, error: "stale-progress" });
  const { user } = await renderShow(rated);
  await user.click(screen.getByRole("checkbox", { name: "S2E1 · Second Draft" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Untick S2E1?" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 450))); // the confirm arms after 400 ms
  await user.click(within(dialog).getByRole("button", { name: "Untick" }));

  expect(await screen.findByText("Couldn't save S2E1. Reload the page and try again.")).toBeTruthy();
  expect(screen.queryByText(/Check your connection/)).toBeNull();
});

// ---------- AC7: the tie prompt ----------

test("AC7 a season rating that ties the top asks which is the favourite; the pick carries the revision", async () => {
  const noFavourite: ShowView = { ...rated, ratingsGrid: { ...rated.ratingsGrid, favouriteSeason: null } };
  rateSeason.mockResolvedValue({
    ok: true, entry: entry({ progressRevision: 4 }),
    seasonTie: { progressRevision: 4, seasons: [{ seasonNumber: 1, tmdbSeasonId: 701 }, { seasonNumber: 2, tmdbSeasonId: 702 }] },
  });
  favouriteSeason.mockResolvedValueOnce({ ok: false, error: "stale-progress" });
  favouriteSeason.mockResolvedValueOnce({ ok: true, entry: { ...entry({ progressRevision: 6 }), ...favourites(null, 702) } as never });
  const { user } = await renderShow(noFavourite);

  await user.click(button("Rate Season 2"));
  await user.type(screen.getByRole("textbox", { name: "Season 2 Rating" }), "8.8{Enter}");
  const dialog = await screen.findByRole("alertdialog", { name: "Seasons 1 and 2 share your top rating." });
  expect(within(dialog).getByText("Which is your favourite?")).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Season 2" }));
  expect(Object.fromEntries(favouriteSeason.mock.calls[0][0])).toEqual({
    id: SHOW_ID, seasonNumber: "2", tmdbSeasonId: "702", progressRevision: "4",
  });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  // The explicit season star has no tie revision guard, so the current revision can advance from 5 to 6.
  await user.click(button("Favourite Season 2"));
  expect(Object.fromEntries(favouriteSeason.mock.calls[1][0])).toEqual({
    id: SHOW_ID, seasonNumber: "2", tmdbSeasonId: "702",
  });
  await waitFor(() => expect(button("Favourite Season 2").getAttribute("aria-pressed")).toBe("true"));
});

test("AC7 Not Now saves nothing", async () => {
  rateSeason.mockResolvedValue({
    ok: true, entry: entry({ progressRevision: 4 }),
    seasonTie: { progressRevision: 4, seasons: [{ seasonNumber: 1, tmdbSeasonId: 701 }, { seasonNumber: 2, tmdbSeasonId: 702 }] },
  });
  const { user } = await renderShow({ ...rated, ratingsGrid: { ...rated.ratingsGrid, favouriteSeason: null } });
  await user.click(button("Rate Season 2"));
  await user.type(screen.getByRole("textbox", { name: "Season 2 Rating" }), "8.8{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Not Now" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(favouriteSeason).not.toHaveBeenCalled();
});

// ---------- AC8: the Watchlist confirm ----------

test("AC8 the Watchlist confirm counts episode ratings and says favourites are cleared", async () => {
  setStatus.mockResolvedValueOnce({
    ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 2,
    clearsFavourites: true, progressRevision: 1,
  });
  const { user } = await renderShow(rated);
  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watchlist" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  expect(within(dialog).getByText("This deletes 5 ticked episodes, 2 episode ratings and 1 season rating. Favourites are cleared.")).toBeTruthy();
});

test("AC8 a move with only favourites still names them", async () => {
  setStatus.mockResolvedValueOnce({
    ok: false, error: "confirm-needed", tickCount: 0, seasonRatingCount: 0, episodeRatingCount: 0,
    clearsFavourites: true, progressRevision: 1,
  });
  const { user } = await renderShow(rated);
  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watchlist" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  expect(within(dialog).getByText("This deletes no ticked episodes and no season ratings. Favourites are cleared.")).toBeTruthy();
});

test("AC8 AC15 a confirmed Watchlist reset stays reset through a partial refresh and a restart", async () => {
  loadSeason.mockResolvedValue(seasonOneRead);
  setStatus.mockResolvedValueOnce({
    ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 3,
    clearsFavourites: true, progressRevision: 1,
  });
  // The refreshed page carries the move's own version, as the server's would.
  const movedAt = new Date("2026-12-16T10:00:00Z");
  setStatus.mockResolvedValueOnce({ ok: true, entry: entry({ status: "watchlist", rating: null, take: null, progressRevision: 3, updatedAt: movedAt }) });
  setStatus.mockResolvedValueOnce({
    ok: true, entry: entry({ status: "watching", rating: null, take: null, progressRevision: 4, updatedAt: new Date("2026-12-16T10:01:00Z") }),
  });
  const { user, rerender } = await renderShow(rated);
  const status = (name: string) => within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name });

  await user.click(button("Season 1"));
  expect(await screen.findByRole("button", { name: "S1E1 Rating, 8.2. Edit Rating" })).toBeTruthy();
  await user.click(status("Watchlist"));
  const dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 450))); // the confirm arms after 400 ms
  await user.click(within(dialog).getByRole("button", { name: "Move to Watchlist" }));
  await waitFor(() => expect(status("Watchlist").getAttribute("aria-pressed")).toBe("true"));

  // The refreshed page: Season 1's list unavailable, Season 2 readable, nothing ticked or rated.
  const unticked = ratedTwo.map((one) => ({ ...one, ticked: false, rating: null }));
  const reset: ShowView = {
    ...rated,
    header: { ...rated.header, status: "watchlist", rating: null, take: null, progressRevision: 3, updatedAt: movedAt },
    ticks: [], progress: null, tickedCount: 0,
    openSeason: { ...rated.openSeason!, episodes: unticked },
    ratingsGrid: {
      source: "catalogue", favouriteEpisode: null, favouriteSeason: null,
      columns: [
        { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: true, cells: [] },
        { seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, cells: unticked.map(cell) },
      ],
    },
  };
  await act(async () => rerender(<ShowScreen show={reset} />));

  await user.click(status("Watching"));
  await waitFor(() => expect(status("Watching").getAttribute("aria-pressed")).toBe("true"));
  // Season 1's old read (revision 1) is still on the page: its rating doesn't come back beside the empty tick.
  expect((screen.getByRole("checkbox", { name: "S1E1 · Pilot Light" }) as HTMLInputElement).checked).toBe(false);
  expect(noButton(/^S1E1 Rating/)).toBeNull();
  expect(button("Rate S1E1")).toBeTruthy();
  expect(button("Favourite Season 1").getAttribute("aria-pressed")).toBe("false");
  await user.click(tab("Ratings"));
  expect(button("S2E1, not rated")).toBeTruthy();
});

// ---------- AC11: the library card lines ----------

test("AC11 show cards list the favourite episode, favourite season or top season; film cards stay as they were", () => {
  const show: LibraryItem = { ...paperMaze, status: "watched", progress: null };
  const { unmount } = render(<EntryBody item={{ ...show, showExtras: [
    { kind: "favourite-episode", label: "S5E14 · Cold Harbor" }, { kind: "favourite-season", seasonNumber: 2 },
  ] }} />);
  const lines = [...document.querySelectorAll(".lib-extra")];
  expect(lines.map((one) => one.textContent)).toEqual(["Favourite episode S5E14 · Cold Harbor", "Favourite season Season 2"]);
  expect(lines.every((one) => one.querySelector("svg"))).toBe(true);
  unmount();

  const topSeason = render(<EntryBody item={{ ...show, showExtras: [{ kind: "top-rated-season", seasonNumber: 2, rating: 91 }] }} />);
  const top = document.querySelector(".lib-extra")!;
  expect(top.textContent).toBe("Top-rated season Season 2 · 9.1");
  expect(top.querySelector(".sr-only")?.textContent).toBe("Top-rated season ");
  expect(top.querySelector(".lib-extra-figure")?.textContent).toBe("9.1");
  topSeason.unmount();

  render(<EntryBody item={{ ...show, showExtras: [
    { kind: "top-rated-episode", seasonNumber: 1, episodeNumber: 4, rating: 100 },
    { kind: "top-rated-season", seasonNumber: 1, rating: 91 },
  ] }} />);
  const [episode, season] = [...document.querySelectorAll(".lib-extra")];
  expect(episode.textContent).toBe("Top-rated episode S1E4 · 10.0");
  expect(episode.querySelector(".sr-only")?.textContent).toBe("Top-rated episode ");
  expect(episode.querySelector(".lib-extra-figure")?.textContent).toBe("10.0");
  expect(episode.querySelector("svg")).toBeNull();
  expect(season.textContent).toBe("Top-rated season Season 1 · 9.1");
});

test("AC11 the library passes each card's lines through", async () => {
  const show: LibraryItem = { ...paperMaze, status: "watching", progress: "S2E5", showExtras: [{ kind: "favourite-episode", label: "S2E4" }] };
  await act(async () => { render(<LibraryScreen library={libraryView([show])} />); });
  expect(screen.getByText("S2E4")).toBeTruthy();
});

// ---------- AC12: the refusal fades after 3 s ----------

function reducedMotion(reduce: boolean) {
  const original = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...original(query), matches: query.includes("min-width") || (reduce && query.includes("reduce")) });
  onTestFinished(() => { window.matchMedia = original; });
}

test.each([[false, "fades out over 200ms"], [true, "goes at once under reduced motion"]])(
  "AC12 the show page's refusal leaves after 3 s (reduced %s: %s)",
  async (reduce) => {
    reducedMotion(reduce);
    vi.useFakeTimers();
    setStatus.mockResolvedValueOnce({ ok: false, error: "caught-up" });
    await act(async () => render(<ShowScreen show={finished} />));
    fireEvent.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watching" }));
    await act(async () => { await Promise.resolve(); });
    const reason = await act(async () => screen.getByText("Untick an episode to move back to Watching"));
    await act(async () => { vi.advanceTimersByTime(2900); });
    expect(reason.hasAttribute("data-leaving")).toBe(false);
    await act(async () => { vi.advanceTimersByTime(100); });
    if (reduce) {
      expect(screen.queryByText("Untick an episode to move back to Watching")).toBeNull();
      return;
    }
    expect(reason.hasAttribute("data-leaving")).toBe(true);
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(screen.queryByText("Untick an episode to move back to Watching")).toBeNull();
  },
);

test("AC12 the library panel's refusal leaves after 3 s too", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  saveShow.mockResolvedValueOnce({ ok: false, error: "caught-up" });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const show: LibraryItem = { ...paperMaze, status: "watched" };
  await act(async () => { render(<LibraryScreen library={libraryView([show])} />); });
  await user.click(screen.getByRole("link", { name: /^Paper Maze/ }));
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  await user.click(within(dialog).getByRole("button", { name: "Watching" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  const reason = await within(dialog).findByText("Untick an episode to move back to Watching");
  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(reason.hasAttribute("data-leaving")).toBe(true);
  await act(async () => { vi.advanceTimersByTime(200); });
  expect(within(dialog).queryByText("Untick an episode to move back to Watching")).toBeNull();
});

// ---------- the look: band tokens, motion ----------

// (Plain string checks: Tailwind scans this file for class names, and regex or template fragments here once sent
// next dev's CSS into a rebuild loop.)
test("the band tokens exist and the cells' press stays in its band", () => {
  const tokens = readFileSync("app/tokens.css", "utf8");
  for (const n of ["1", "2", "3", "4", "5"]) {
    expect(tokens.includes("--mt-band-" + n + "-bg")).toBe(true);
    expect(tokens.includes("--mt-band-" + n + "-fg")).toBe(true);
  }
  const css = readFileSync("app/shows/" + "[id]" + "/show.css", "utf8");
  const start = css.indexOf(".show-cell:active:not(:focus-visible) {");
  const press = css.slice(start, css.indexOf("}", start));
  expect(start).toBeGreaterThan(0);
  expect(press.includes("scale(0.98)") && press.includes("100ms")).toBe(true);
  expect(css.includes("transition: all;")).toBe(false);
});

// Keep a fixture helper in use so the shared one stays honest.
test("fixtures: an unaired episode is not aired", () => {
  expect(episode(9, 1, "Later", "2030-01-01").aired).toBe(false);
});
