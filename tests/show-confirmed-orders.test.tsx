import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import {
  loadShowSeasonAction, rateEpisodeAction, rateSeasonAction, saveEntryFieldAction,
  setFavouriteSeasonAction, setShowStatusAction, tickEpisodeAction, tickUpToSeasonAction, untickFromHereAction,
} from "@/app/actions/entries";
import { confirmWrite, emptyReconciliation, receivePage, receiveRead, reconcile, retirePending, type Confirmation, type Change } from "@/app/shows/[id]/reconcile";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";
import type { ShowSeasonRead } from "@/lib/dal";
import { renderShow } from "./render-show";
import { episode, oneSeason, seasonFetchedAt, seasonOne, seasonTwo, SHOW_ID, tmdbDown, watching, cell, ratedEntry, favourites as favouriteFields, rated, ratedTwo, readCoverage, tickCoverage, untickCoverage, pageCoverage, seasonRatingObservation } from "./show-fixtures";

vi.mock("@/app/actions/entries", async () => ({
  ...(await import("./show-action-mocks")).mockShowActions(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/shows/" + SHOW_ID,
}));

beforeEach(() => vi.resetAllMocks());
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
const status = (name: string) => within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name });
const pressed = (name: string) => button(name).getAttribute("aria-pressed");
const stamp = (offset: number) => new Date(+watching.header.updatedAt + offset);
const version = (progressRevision: number, offset = progressRevision - 1) => ({ progressRevision, updatedAt: stamp(offset) });
type Episode = (typeof seasonOne)[number];
const column = (seasonNumber: number, episodes: Episode[]) => ({
  seasonNumber, firstEpisodeNumber: 1, unavailable: false, fetchedAt: seasonFetchedAt, cells: episodes.map(cell),
});
const missing = (seasonNumber: number) => ({ seasonNumber, firstEpisodeNumber: 1, unavailable: true, cells: [] });
const tick = ({ id, seasonNumber, episodeNumber }: Episode) => ({ tmdbEpisodeId: id, seasonNumber, episodeNumber });
const ratedOne = [{ ...seasonOne[0], rating: 82 }, ...seasonOne.slice(1)];
const catalogue: ShowView = {
  ...rated,
  ratingsGrid: { ...rated.ratingsGrid, columns: [column(1, ratedOne), column(2, ratedTwo)] },
};
const blank = (ones: Episode[]) => ones.map(one => ({ ...one, rating: null, ticked: false }));
const resetPage: ShowView = {
  ...catalogue,
  header: { ...catalogue.header, ...version(2), headerRevision: 2, status: "watchlist", rating: null, take: null },
  coverage: pageCoverage([]), ticks: [], tickedCount: 0, progress: null,
  nextEpisode: seasonOne[0],
  openSeason: { seasonNumber: 1, unavailable: false, fetchedAt: seasonFetchedAt, episodes: blank(seasonOne) },
  seasons: catalogue.seasons.map(one => ({ ...one, rating: null, savedRating: null })),
  ratingsGrid: { source: "catalogue", columns: [column(1, blank(seasonOne)), column(2, blank(seasonTwo))],
    favouriteEpisode: null, favouriteSeason: null },
};
const restarted: ShowView = { ...resetPage, header: { ...resetPage.header, status: "watching", updatedAt: stamp(2) } };
function saved(revision: number, fields: NonNullable<Parameters<typeof ratedEntry>[0]> = {}, episodeId: number | null = 1201, seasonId: number | null = 701) {
  return ratedEntry({ ...version(revision), ...favouriteFields(episodeId, seasonId), ...fields });
}
const read = (number: number, episodes: Episode[], progressRevision: number, fetchedAt = seasonFetchedAt): ShowSeasonRead => ({
  seasonNumber: number, episodes, progressRevision, fetchedAt, unavailable: false, coverage: readCoverage(episodes, fetchedAt), seasonCount: 3, seasonCountAt: fetchedAt,
  status: "watching" as const, updatedAt: stamp(progressRevision - 1), headerRevision: 0, rating: catalogue.header.rating, take: catalogue.header.take,
});

test("a confirmed Clear cannot resurrect from an old read on a later partial page", async () => {
  vi.mocked(loadShowSeasonAction).mockResolvedValueOnce(read(1, ratedOne, 1));
  const { user, rerender } = await renderShow(catalogue);
  await user.click(button("Season 1"));
  expect(button("S1E1 Rating, 8.2. Edit Rating")).toBeTruthy();
  // Another tab clears E1's score. This page explicitly observes the null at revision 2.
  const cleared: ShowView = {
    ...catalogue, header: { ...catalogue.header, ...version(2) },
    ratingsGrid: { ...catalogue.ratingsGrid, columns: [column(1, seasonOne), column(2, ratedTwo)] },
  };
  await act(async () => rerender(<ShowScreen show={cleared} />));
  expect(button("Rate S1E1")).toBeTruthy();
  // A later favourite toggle advances the revision, but the catalogue cannot return S1's list.
  const partial: ShowView = {
    ...cleared, header: { ...cleared.header, ...version(3, 1) }, airedCount: null,
    seasons: [{ ...cleared.seasons[0], aired: false, airedCount: null }, ...cleared.seasons.slice(1)],
    ratingsGrid: { ...cleared.ratingsGrid, favouriteSeason: null, columns: [missing(1), column(2, ratedTwo)] },
  };
  await act(async () => rerender(<ShowScreen show={partial} />));
  const onSeasons = screen.queryByRole("button", { name: "S1E1 Rating, 8.2. Edit Rating" }) !== null;
  await user.click(tab("Ratings"));
  const onRatings = screen.queryByRole("button", { name: "S1E1, 8.2" }) !== null;
  expect({ onSeasons, onRatings }).toEqual({ onSeasons: false, onRatings: false });
  expect(button("S1E1, not rated")).toBeTruthy();
  await user.click(tab("Seasons"));
  expect(button("Rate S1E1")).toBeTruthy();
});

test.each(["rating", "take"] as const)("a held old header %s save must stay cleared after Watchlist and Watching", async field => {
  const response = Promise.withResolvers<Awaited<ReturnType<typeof saveEntryFieldAction>>>();
  vi.mocked(saveEntryFieldAction).mockReturnValueOnce(response.promise);
  const { user, rerender } = await renderShow(catalogue);
  const value = field === "rating" ? "8.5" : "Old draft saved before the reset";
  await user.click(button(field === "rating" ? "Your Rating, 9.1. Edit Rating" : /^Your Take:/));
  const input = screen.getByRole("textbox", { name: field === "rating" ? "Your Rating" : "Your Take" });
  await user.clear(input);
  await user.type(input, value);
  if (field === "rating") await user.keyboard("{Enter}");
  else await user.click(button("Save"));
  expect(saveEntryFieldAction).toHaveBeenCalledExactlyOnceWith(SHOW_ID, field, value);
  try {
    // The field-only save committed at R1; reset and restart happened in another tab while its reply was in flight.
    await act(async () => rerender(<ShowScreen show={resetPage} />));
    await act(async () => rerender(<ShowScreen show={restarted} />));
    expect(button(field === "rating" ? "Rate" : "Add Your Take")).toBeTruthy();
  } finally {
    await act(async () => response.resolve({ ok: true, entry: saved(1, field === "rating" ? { rating: 85, headerRevision: 1 } : { take: value, headerRevision: 1 }) }));
  }
  const old = screen.queryByRole("button", { name: field === "rating" ? "Your Rating, 8.5. Edit Rating" : "Your Take: " + value + " Edit Take" });
  expect(old).toBeNull();
});

test("an older page cannot discard an acknowledged header save at a higher progress revision", async () => {
  // A tick in another tab advances progress to R2, then the local field-only save commits at R2.
  vi.mocked(saveEntryFieldAction).mockResolvedValueOnce({ ok: true, entry: saved(2, { rating: 85, headerRevision: 1 }) });
  const { user, rerender } = await renderShow(catalogue);
  await user.click(button("Your Rating, 9.1. Edit Rating"));
  const input = screen.getByRole("textbox", { name: "Your Rating" });
  await user.clear(input);
  await user.type(input, "8.5{Enter}");
  expect(await screen.findByRole("button", { name: "Your Rating, 8.5. Edit Rating" })).toBeTruthy();
  await act(async () => rerender(<ShowScreen show={{ ...catalogue }} />));
  const label = screen.getByRole("button", { name: /^Your Rating,/ }).getAttribute("aria-label");
  expect(label).toBe("Your Rating, 8.5. Edit Rating");
});

test("the older outage page must not restore reset progress in the summary", async () => {
  const { rerender } = await renderShow(catalogue);
  await act(async () => rerender(<ShowScreen show={resetPage} />));
  await act(async () => rerender(<ShowScreen show={restarted} />));
  expect(screen.getByRole("heading", { name: "Not Started Yet" })).toBeTruthy();
  const oldOutage: ShowView = {
    ...tmdbDown, header: catalogue.header, coverage: pageCoverage(catalogue.ticks), ticks: catalogue.ticks, tickedCount: 5, progress: catalogue.progress,
    ratingsGrid: { ...catalogue.ratingsGrid, source: "copies", columns: [
      column(1, [ratedOne[0]]), column(2, [ratedTwo[0]]),
    ] },
  };
  await act(async () => rerender(<ShowScreen show={oldOutage} />));
  const heading = document.querySelector(".show-progress-title")?.textContent;
  const count = document.querySelector(".show-progress-line")?.textContent;
  expect(heading).toBe("Not Started Yet");
  expect(count).toMatch(/^0/);
});

const thirdSeason = [episode(3, 1, "Third Draft", "2024-01-01", true), episode(3, 2, "Last Draft", "2024-01-02")];
const seasonThreeSummary = { ...watching.seasons[2], episodeCount: 2, aired: true, airedCount: 2, airDate: "2024-01-01" };
test("Watched must supersede an older pending Untick from Here for a folded, unread season", async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<typeof untickFromHereAction>>>();
  const mark = Promise.withResolvers<Awaited<ReturnType<typeof setShowStatusAction>>>();
  vi.mocked(untickFromHereAction).mockReturnValueOnce(old.promise);
  vi.mocked(setShowStatusAction).mockReturnValueOnce(mark.promise);
  vi.mocked(loadShowSeasonAction).mockResolvedValueOnce(read(1, seasonOne, 1));
  const initial: ShowView = {
    ...watching, seasons: [...watching.seasons.slice(0, 2), seasonThreeSummary],
    openSeason: { seasonNumber: 3, unavailable: false, fetchedAt: seasonFetchedAt, episodes: thirdSeason },
    coverage: pageCoverage([...watching.ticks, tick(thirdSeason[0])]), ticks: [...watching.ticks, tick(thirdSeason[0])], nextEpisode: thirdSeason[1], progress: "S3E1",
    airedCount: 8, tickedCount: 6,
    ratingsGrid: { ...watching.ratingsGrid, columns: [column(1, seasonOne), column(2, seasonTwo), column(3, thirdSeason)] },
  };
  const allAired = [...seasonOne, ...seasonTwo, ...thirdSeason].filter(one => one.aired);
  const deleted = initial.ticks.filter(one => one.tmdbEpisodeId !== seasonOne[0].id).map(one => one.tmdbEpisodeId);
  const watchedPage: ShowView = {
    ...initial, header: { ...initial.header, ...version(3), status: "watched" },
    coverage: pageCoverage(allAired.map(tick)), ticks: allAired.map(tick), progress: "S3E2", tickedCount: 8, nextEpisode: null,
    openSeason: { ...initial.openSeason!, episodes: thirdSeason.map(one => ({ ...one, ticked: true })) },
  };
  const { user, rerender } = await renderShow(initial);
  try {
    await user.click(button("Season 1"));
    expect(loadShowSeasonAction).toHaveBeenCalledExactlyOnceWith(SHOW_ID, 1);
    // Season 2 has ticks from the page, but its list has never been opened.
    await user.click(button("Untick from Here, S1E2"));
    expect(untickFromHereAction).toHaveBeenCalledOnce();
    await user.click(status("Watched"));
    const dialog = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
    await act(async () => new Promise(resolve => setTimeout(resolve, 450)));
    await user.click(within(dialog).getByRole("button", { name: "Mark Watched" }));
    expect(setShowStatusAction).toHaveBeenCalledExactlyOnceWith(SHOW_ID, "watched");
    // Untick committed first at R2. Watched reticked every aired episode at R3, then replied first.
    await act(async () => mark.resolve({ coverage: tickCoverage(allAired), ok: true, entry: saved(3, { status: "watched" }, null, null) }));
    await act(async () => rerender(<ShowScreen show={watchedPage} />));
    const bar = screen.getByRole("progressbar");
    expect.soft(bar.getAttribute("aria-valuenow")).toBe("8");
    expect.soft(status("Watched").getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(async () => {
      mark.resolve({ coverage: tickCoverage(allAired), ok: true, entry: saved(3, { status: "watched" }, null, null) });
      old.resolve({ coverage: untickCoverage(deleted), ok: true, entry: saved(2, {}, null, null), deletedTmdbEpisodeIds: deleted });
    });
  }
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("8");
});

test("a newer season read after a remote reset and retick must leave Watchlist", async () => {
  const initial = { ...catalogue, seasons: [...catalogue.seasons.slice(0, 2), seasonThreeSummary],
    airedCount: 8, ratingsGrid: { ...catalogue.ratingsGrid, columns: [...catalogue.ratingsGrid.columns, column(3, blank(thirdSeason))] } };
  const load = vi.mocked(loadShowSeasonAction);
  load.mockResolvedValueOnce({ ...read(1, blank(seasonOne), 2), watchlistAt: stamp(1), status: "watchlist", headerRevision: 1, rating: null, take: null });
  load.mockResolvedValueOnce({ ...read(3, thirdSeason, 3), headerRevision: 1, rating: null, take: null });
  const { user } = await renderShow(initial);
  await user.click(button("Season 1"));
  await waitFor(() => expect(status("Watchlist").getAttribute("aria-pressed")).toBe("true"));
  // The other tab moved to Watching and ticked S3E1 at R3; there is another aired episode.
  await user.click(button("Season 3"));
  const check = await screen.findByRole<HTMLInputElement>("checkbox", { name: "S3E1 · Third Draft" });
  expect(check.checked).toBe(true);
  expect(status("Watching").getAttribute("aria-pressed")).toBe("true");
});

test("a late favourite reply must respect both favourite IDs in a newer tick result", async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<typeof setFavouriteSeasonAction>>>();
  vi.mocked(setFavouriteSeasonAction).mockReturnValueOnce(old.promise);
  vi.mocked(tickEpisodeAction).mockResolvedValueOnce({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: saved(4, { status: "watched" }, 1201, 701) });
  const { user } = await renderShow(catalogue);
  try {
    await user.click(button("Favourite Season 2")); // committed R2
    // A different tab selected S1 at R3. The local tick at R4 returned that full entry.
    await user.click(screen.getByRole("checkbox", { name: "S2E3 · Attic Window" }));
    await waitFor(() => expect(status("Watched").getAttribute("aria-pressed")).toBe("true"));
  } finally {
    await act(async () => old.resolve({ ok: true, entry: saved(2, version(2, 0), 1201, 702) }));
  }
  const observed = [pressed("Favourite Season 1"), pressed("Favourite Season 2")];
  expect(observed).toEqual(["true", "false"]);
});

test.each([false, true])("recovered columns show a moved episode once (older grid arrives last: %s)", async lateGrid => {
  const partial: ShowView = {
    ...catalogue, airedCount: null,
    seasons: [{ ...catalogue.seasons[0], aired: false, airedCount: null }, ...catalogue.seasons.slice(1)],
    ratingsGrid: { ...catalogue.ratingsGrid, columns: [missing(1), column(2, ratedTwo)] },
  };
  const moved = { ...ratedTwo[0], seasonNumber: 1, episodeNumber: 4 };
  vi.mocked(loadShowSeasonAction).mockResolvedValueOnce(read(1, [...ratedOne, moved], 1, new Date(+seasonFetchedAt + 1000)));
  const { user, rerender } = await renderShow(lateGrid ? catalogue : partial);
  await user.click(button("Season 1"));
  if (lateGrid) await act(async () => rerender(<ShowScreen show={{ ...partial }} />));
  expect(button("S1E4 Rating, 9.6. Edit Rating")).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "S2E1 · Second Draft" })).toBeNull();
  await user.click(tab("Ratings"));
  const copies = screen.getAllByRole("button", { name: /9\.6, favourite episode/ }).map(one => one.getAttribute("aria-label"));
  expect(copies).toEqual(["S1E4, 9.6, favourite episode"]);
  expect(screen.getByText("2 of 6 aired episodes rated")).toBeTruthy();
});

test("an older season rating must not reopen a superseded tie choice", async () => {
  const hold = Promise.withResolvers<Awaited<ReturnType<typeof rateSeasonAction>>>();
  vi.mocked(rateSeasonAction).mockReturnValueOnce(hold.promise);
  vi.mocked(setFavouriteSeasonAction).mockResolvedValueOnce({ ok: true, entry: saved(3, version(3, 1), 1201, 701) })
    .mockResolvedValueOnce({ ok: false, error: "stale-progress" });
  const { user } = await renderShow({ ...catalogue, ratingsGrid: { ...catalogue.ratingsGrid, favouriteSeason: null } });
  try {
    await user.click(button("Rate Season 2"));
    await user.type(screen.getByRole("textbox", { name: "Season 2 Rating" }), "8.8{Enter}");
    expect(rateSeasonAction).toHaveBeenCalledOnce();
    // The season rating created the tie at R2; user directly picked S1 at R3 before the rating reply arrived.
    await user.click(button("Favourite Season 1"));
    await waitFor(() => expect(pressed("Favourite Season 1")).toBe("true"));
  } finally {
    await act(async () => hold.resolve({ ok: true, entry: saved(2, {}, 1201, null), seasonRating: seasonRatingObservation(702, 88),
      seasonTie: { progressRevision: 2, seasons: [{ seasonNumber: 1, tmdbSeasonId: 701 }, { seasonNumber: 2, tmdbSeasonId: 702 }] },
    }));
  }
  const prompt = screen.queryByRole("alertdialog");
  expect(prompt).toBeNull();
});

test("status-only reset at the same progress revision must reject a held pre-reset header save", async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<typeof saveEntryFieldAction>>>();
  vi.mocked(saveEntryFieldAction).mockReturnValueOnce(response.promise);
  // Watching, with only the header fields saved, no progress data which would increment the revision on reset.
  const initial: ShowView = { ...resetPage, header: { ...catalogue.header } };
  const empty: ShowView = { ...initial, header: { ...initial.header, status: "watchlist", rating: null, take: null, headerRevision: 2, updatedAt: stamp(1) } };
  const back: ShowView = { ...empty, header: { ...empty.header, status: "watching", updatedAt: stamp(2) } };
  const { user, rerender } = await renderShow(initial);
  await user.click(button("Your Rating, 9.1. Edit Rating"));
  const input = screen.getByRole("textbox", { name: "Your Rating" });
  await user.clear(input);
  await user.type(input, "8.5{Enter}");
  try {
    await act(async () => rerender(<ShowScreen show={empty} />));
    await act(async () => rerender(<ShowScreen show={back} />));
    expect(button("Rate")).toBeTruthy();
  } finally {
    await act(async () => response.resolve({ ok: true, entry: saved(1, { rating: 85, headerRevision: 1 }, null, null) }));
  }
  expect(screen.queryByRole("button", { name: "Your Rating, 8.5. Edit Rating" })).toBeNull();
});

test("an unrelated confirmed Clear cannot cancel a still-pending Watched status click", async () => {
  const marking = Promise.withResolvers<Awaited<ReturnType<typeof setShowStatusAction>>>();
  vi.mocked(setShowStatusAction).mockReturnValueOnce(marking.promise);
  vi.mocked(rateEpisodeAction).mockResolvedValueOnce({ coverage: [], ok: true, entry: saved(2) });
  const { user } = await renderShow(catalogue);
  try {
    await user.click(status("Watched"));
    const dialog = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
    await act(async () => new Promise(resolve => setTimeout(resolve, 450)));
    await user.click(within(dialog).getByRole("button", { name: "Mark Watched" }));
    expect(setShowStatusAction).toHaveBeenCalledExactlyOnceWith(SHOW_ID, "watched");
    expect(status("Watched").getAttribute("aria-pressed")).toBe("true");
    // The user clears a rating while the status save is out. Clear commits first, at R2.
    await user.click(button("S2E1 Rating, 9.6. Edit Rating"));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(button("Rate S2E1")).toBeTruthy());
    expect(status("Watched").getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(async () => marking.resolve({ coverage: tickCoverage([...seasonOne, ...seasonTwo.filter(one => one.aired)]), ok: true, entry: saved(3, { status: "watched" }) }));
  }
});

test("a displayed tie choice refused by the server closes with the save failure", async () => {
  vi.mocked(rateSeasonAction).mockResolvedValueOnce({ ok: true, entry: saved(2, {}, 1201, null), seasonRating: seasonRatingObservation(702, 88),
    seasonTie: { progressRevision: 2, seasons: [{ seasonNumber: 1, tmdbSeasonId: 701 }, { seasonNumber: 2, tmdbSeasonId: 702 }] },
  });
  vi.mocked(setFavouriteSeasonAction).mockResolvedValueOnce({ ok: false, error: "stale-progress" });
  const { user } = await renderShow({ ...catalogue, ratingsGrid: { ...catalogue.ratingsGrid, favouriteSeason: null } });
  await user.click(button("Rate Season 2"));
  await user.type(screen.getByRole("textbox", { name: "Season 2 Rating" }), "8.8{Enter}");
  const prompt = await screen.findByRole("alertdialog");
  await user.click(within(prompt).getByRole("button", { name: "Season 2" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByText(/Couldn't save.*Reload the page and try again/)).toBeTruthy();
});

test("a late partial observation can still learn the Clear from an older complete page", () => {
  const complete = { ...catalogue, header: { ...catalogue.header, ...version(2) },
    ratingsGrid: { ...catalogue.ratingsGrid, columns: [column(1, seasonOne), column(2, ratedTwo)] } };
  const partial = { ...complete, header: { ...complete.header, ...version(3) },
    ratingsGrid: { ...complete.ratingsGrid, columns: [missing(1), column(2, ratedTwo)] } };
  let state = receivePage(emptyReconciliation, partial);
  state = receivePage(state, complete);
  state = receiveRead(state, read(1, ratedOne, 1));
  expect(reconcile(partial, state).ratingOf(ratedOne[0].id)).toBeNull();
});

test.each([false, true])("both header fields follow the newest header version (newer first: %s)", newerFirst => {
  const first: Confirmation = { kind: "header-rating", value: 85, entry: saved(1, { headerRevision: 1, rating: 85 }) };
  const second: Confirmation = { kind: "header-take", value: "Second tab", entry: saved(1, { headerRevision: 2, rating: 85, take: "Second tab" }) };
  let state = receivePage(emptyReconciliation, catalogue);
  for (const write of newerFirst ? [second, first] : [first, second]) state = confirmWrite(state, write);
  const result = reconcile(catalogue, state);
  expect([result.headerRating, result.headerTake]).toEqual([85, "Second tab"]);
  // A page carrying the latest full header can replace both fields even if its progress is unchanged.
  const latest = { ...catalogue, header: { ...catalogue.header, headerRevision: 3, rating: 73, take: "Second tab" } };
  state = receivePage(state, latest);
  state = confirmWrite(state, first);
  expect([reconcile(latest, state).headerRating, reconcile(latest, state).headerTake]).toEqual([73, "Second tab"]);
});

test.each([false, true])("an older catalogue position cannot erase the saved tick (newer read first: %s)", newerFirst => {
  const moved = { ...ratedTwo[0], seasonNumber: 1, episodeNumber: 4, ticked: false,
    savedTick: tick(ratedTwo[0]) };
  const outdatedPosition = read(1, [...ratedOne, moved], 2, new Date(+seasonFetchedAt - 1000));
  const state = newerFirst ? receivePage(receiveRead(emptyReconciliation, outdatedPosition), catalogue)
    : receiveRead(receivePage(emptyReconciliation, catalogue), outdatedPosition);
  expect(reconcile(catalogue, state).progress.ticks.get(moved.id)).toEqual({
    id: moved.id, seasonNumber: 2, episodeNumber: 1,
  });
});

test.each([false, true])("a successful tick observes both favourite IDs (newer first: %s)", newerFirst => {
  const older: Confirmation = { kind: "favourites", entry: saved(2, {}, 1201, 702) };
  const newer: Confirmation = { kind: "progress", coverage: tickCoverage([seasonTwo[2]]), entry: saved(4, { status: "watched" }, 1202, 701),
    change: { kind: "tick", episodes: [seasonTwo[2]] } };
  let state = receivePage(emptyReconciliation, catalogue);
  for (const write of newerFirst ? [newer, older] : [older, newer]) state = confirmWrite(state, write);
  expect(reconcile(catalogue, state).favourites).toEqual({ episode: 1202, season: 701 });
});

test.each([false, true])("a restart read wins over a reset read (newer first: %s)", newerFirst => {
  const reset = { ...read(1, blank(seasonOne), 2), status: "watchlist" as const,
    watchlistAt: stamp(1), headerRevision: 1, rating: null, take: null };
  const next = { ...read(2, [{ ...seasonTwo[0], rating: null }, ...blank(seasonTwo.slice(1))], 3),
    headerRevision: 1, rating: null, take: null };
  let state = receivePage(emptyReconciliation, catalogue);
  for (const observation of newerFirst ? [next, reset] : [reset, next]) state = receiveRead(state, observation);
  const result = reconcile(catalogue, state);
  expect(result.base.status).toBe("watching");
  expect([...result.base.ticks.keys()]).toEqual([1201]);
});

test("a newer page supersedes a displayed tie before another choice can be made", async () => {
  vi.mocked(rateSeasonAction).mockResolvedValueOnce({ ok: true, entry: saved(2, {}, 1201, null), seasonRating: seasonRatingObservation(702, 88),
    seasonTie: { progressRevision: 2, seasons: [{ seasonNumber: 1, tmdbSeasonId: 701 }, { seasonNumber: 2, tmdbSeasonId: 702 }] },
  });
  const initial = { ...catalogue, ratingsGrid: { ...catalogue.ratingsGrid, favouriteSeason: null } };
  const { user, rerender } = await renderShow(initial);
  await user.click(button("Rate Season 2"));
  await user.type(screen.getByRole("textbox", { name: "Season 2 Rating" }), "8.8{Enter}");
  expect(await screen.findByRole("alertdialog")).toBeTruthy();
  await act(async () => rerender(<ShowScreen show={{ ...catalogue, header: { ...catalogue.header, ...version(3) } }} />));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("an earlier confirmed Untick followed by Watched leaves all ticks checked", () => {
  const old = Symbol(), mark = Symbol();
  const untick: Change = { kind: "untick-from", from: seasonOne[1] };
  const watched: Change = { kind: "status", status: "watched", episodes: seasonOne };
  const before = receivePage(emptyReconciliation, catalogue);
  let state = { ...before, pending: new Map<symbol, Change>([[old, untick], [mark, watched]]) } as typeof before;
  const removed: Change = { kind: "untick", ids: catalogue.ticks.slice(1).map(one => one.tmdbEpisodeId) };
  state = retirePending(state, old, removed, untickCoverage(removed.ids));
  state = confirmWrite(state, { kind: "progress", change: removed, entry: saved(2), coverage: untickCoverage(removed.ids) });
  state = retirePending(state, mark, watched, tickCoverage([...seasonOne, ...seasonTwo.filter(one => one.aired)]));
  state = confirmWrite(state, { kind: "progress", change: watched, entry: saved(3, { status: "watched" }), coverage: tickCoverage([...seasonOne, ...seasonTwo.filter(one => one.aired)]) });
  const page = { ...catalogue, header: { ...catalogue.header, ...version(3), status: "watched" as const },
    coverage: pageCoverage([...seasonOne, ...seasonTwo.filter(one => one.aired)].map(tick)), ticks: [...seasonOne, ...seasonTwo.filter(one => one.aired)].map(tick) };
  expect(reconcile(page, receivePage(state, page)).progress.ticks.size).toBe(6);
  expect(reconcile(page, receivePage(state, page)).progress.status).toBe("watched");
});

test("an older outage arriving first cannot restore the summary after a reset and restart", async () => {
  const oldOutage: ShowView = { ...tmdbDown, header: catalogue.header };
  const { rerender } = await renderShow(oldOutage);
  await act(async () => rerender(<ShowScreen show={resetPage} />));
  await act(async () => rerender(<ShowScreen show={restarted} />));
  expect(screen.getByRole("heading", { name: "Not Started Yet" })).toBeTruthy();
  expect(document.querySelector(".show-progress-line")?.textContent).toMatch(/^0/);
});

test("a Watchlist reset clears a header save received before the reset", () => {
  let state = receivePage(emptyReconciliation, catalogue);
  state = confirmWrite(state, { kind: "header-rating", value: 85, entry: saved(1, { rating: 85, headerRevision: 1 }) });
  state = receivePage(state, resetPage);
  state = receivePage(state, restarted);
  const { headerRating, headerTake } = reconcile(restarted, state);
  expect([headerRating, headerTake]).toEqual([null, null]);
});

test("a rating Clear arriving after Watched still clears the rating without undoing status", () => {
  let state = receivePage(emptyReconciliation, catalogue);
  const mark: Confirmation = { kind: "progress", change: { kind: "status", status: "watched", episodes: [...seasonOne, ...seasonTwo.filter(one => one.aired)] },
    entry: saved(3, { status: "watched" }), coverage: tickCoverage([...seasonOne, ...seasonTwo.filter(one => one.aired)]) };
  const clear: Confirmation = { kind: "episode-rating", episode: ratedTwo[0], value: null, entry: saved(2), coverage: [] };
  state = confirmWrite(state, mark);
  state = confirmWrite(state, clear);
  const result = reconcile(catalogue, state);
  expect(result.progress.status).toBe("watched");
  expect(result.progress.ticks.size).toBe(6);
  expect(result.ratingOf(ratedTwo[0].id)).toBeNull();
});

test.each([false, true])("Ratings keeps the freshest page catalogue when replies cross (newer first: %s)", async newerFirst => {
  const moved = { ...ratedTwo[0], seasonNumber: 1, episodeNumber: 4 };
  const freshAt = new Date(+seasonFetchedAt + 1000);
  const fresh: ShowView = {
    ...catalogue,
    header: { ...catalogue.header, ...version(2) },
    openSeason: { seasonNumber: 1, unavailable: false, fetchedAt: freshAt, episodes: [...ratedOne, moved] },
    coverage: pageCoverage(catalogue.ticks.map(one => one.tmdbEpisodeId === moved.id ? tick(moved) : one), freshAt), ticks: catalogue.ticks.map(one => one.tmdbEpisodeId === moved.id ? tick(moved) : one),
    ratingsGrid: { ...catalogue.ratingsGrid, favouriteEpisode: { ...catalogue.ratingsGrid.favouriteEpisode!, seasonNumber: 1, episodeNumber: 4 }, columns: [
      { ...column(1, [...ratedOne, moved]), fetchedAt: freshAt },
      { ...column(2, ratedTwo.slice(1)), fetchedAt: freshAt },
    ] },
  };
  const { user, rerender } = await renderShow(newerFirst ? fresh : catalogue);
  await act(async () => rerender(<ShowScreen show={newerFirst ? catalogue : fresh} />));
  await user.click(tab("Ratings"));
  expect(screen.getAllByRole("button", { name: /9\.6, favourite episode/ }).map(one => one.getAttribute("aria-label")))
    .toEqual(["S1E4, 9.6, favourite episode"]);
  expect(screen.getByText("2 of 6 aired episodes rated")).toBeTruthy();
});


const initialThreeSeasons: ShowView = {
  ...watching, seasons: [...watching.seasons.slice(0, 2), seasonThreeSummary],
  openSeason: { seasonNumber: 3, unavailable: false, fetchedAt: seasonFetchedAt, episodes: thirdSeason },
  coverage: pageCoverage([...watching.ticks, tick(thirdSeason[0])]), ticks: [...watching.ticks, tick(thirdSeason[0])], nextEpisode: thirdSeason[1], progress: "S3E1",
  airedCount: 8, tickedCount: 6,
  ratingsGrid: { ...watching.ratingsGrid, columns: [column(1, seasonOne), column(2, seasonTwo), column(3, thirdSeason)] },
};

test.each([false, true])("Tick Up to Season covers unread episodes across overlapping range Untick replies (newer first: %s)", async newerFirst => {
  const old = Promise.withResolvers<Awaited<ReturnType<typeof untickFromHereAction>>>();
  const bulk = Promise.withResolvers<Awaited<ReturnType<typeof tickUpToSeasonAction>>>();
  vi.mocked(untickFromHereAction).mockReturnValueOnce(old.promise);
  vi.mocked(tickUpToSeasonAction).mockReturnValueOnce(bulk.promise);
  vi.mocked(loadShowSeasonAction).mockResolvedValueOnce(read(1, seasonOne, 1));
  const allAired = [...seasonOne, ...seasonTwo.filter(one => one.aired)];
  const before = initialThreeSeasons;
  const confirmed: ShowView = {
    ...before, header: { ...before.header, progressRevision: 3, updatedAt: stamp(2) },
    coverage: pageCoverage(allAired.map(tick)), ticks: allAired.map(tick), progress: "S2E3", tickedCount: 6, nextEpisode: thirdSeason[0],
    openSeason: { ...before.openSeason!, episodes: thirdSeason.map(one => ({ ...one, ticked: false })) },
  };
  const { user, rerender } = await renderShow(before);
  try {
    await user.click(button("Season 1"));
    expect(loadShowSeasonAction).toHaveBeenCalledExactlyOnceWith(SHOW_ID, 1);
    await user.click(button("Untick from Here, S1E2"));
    expect(untickFromHereAction).toHaveBeenCalledOnce();
    await user.click(button("Tick Up to Season 2"));
    expect(tickUpToSeasonAction).toHaveBeenCalledOnce();
    if (!newerFirst) await act(async () => old.resolve({ ok: true, entry: saved(2, {}, null, null), deletedTmdbEpisodeIds: before.ticks.slice(1).map(t => t.tmdbEpisodeId), coverage: untickCoverage(before.ticks.slice(1).map(t => t.tmdbEpisodeId)) }));
    await act(async () => bulk.resolve({ ok: true, entry: saved(3, {}, null, null), coverage: tickCoverage(allAired) }));
    await act(async () => rerender(<ShowScreen show={confirmed} />));
    const bar = screen.getByRole("progressbar");
    console.log("R3 bulk tick plus page, with old range reply held", {
      tickCount: bar.getAttribute("aria-valuenow"), summary: document.querySelector(".show-progress-line")?.textContent,
    });
    expect.soft(bar.getAttribute("aria-valuenow")).toBe("6");
    expect.soft(screen.queryByText("3 of 4 watched · 2025")).toBeTruthy();
  } finally {
    await act(async () => {
      bulk.resolve({ ok: true, entry: saved(3, {}, null, null), coverage: tickCoverage(allAired) });
      old.resolve({ ok: true, entry: saved(2, {}, null, null), deletedTmdbEpisodeIds: before.ticks.slice(1).map(t => t.tmdbEpisodeId), coverage: untickCoverage(before.ticks.slice(1).map(t => t.tmdbEpisodeId)) });
    });
  }
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("6");
});

test("a newly aired and rated episode read from a folded season updates both summary and Ratings", async () => {
  const future = episode(3, 1, "Premiere", "2027-02-06");
  const newlyAired = { ...future, aired: true, airDate: "2026-12-12", ticked: true, rating: 82 };
  const two = seasonTwo.map(one => ({ ...one, ticked: one.aired }));
  const fullTicks = [...seasonOne, ...two.filter(one => one.aired)].map(tick);
  const before: ShowView = {
    ...watching, header: { ...watching.header, status: "watched" },
    seasons: [...watching.seasons.slice(0, 2), { ...watching.seasons[2], episodeCount: 1, airedCount: 0, aired: false, airDate: future.airDate }],
    openSeason: { ...watching.openSeason!, episodes: two }, coverage: pageCoverage(fullTicks), ticks: fullTicks,
    progress: "S2E3", tickedCount: 6, nextEpisode: null,
    ratingsGrid: { ...watching.ratingsGrid, columns: [column(1, seasonOne), column(2, two)] },
  };
  vi.mocked(loadShowSeasonAction).mockResolvedValueOnce({ ...read(3, [newlyAired], 2, new Date(+seasonFetchedAt + 1000)), status: "watched" });
  const { user } = await renderShow(before);
  await user.click(button("Season 3"));
  expect((await screen.findByRole<HTMLInputElement>("checkbox", { name: "S3E1 · Premiere" })).checked).toBe(true);
  expect(button("S3E1 Rating, 8.2. Edit Rating")).toBeTruthy();
  const bar = screen.queryByRole("progressbar");
  const summary = document.querySelector(".show-progress-line")?.textContent;
  const count = bar ? Number(bar.getAttribute("aria-valuenow")) : null;
  const total = bar ? Number(bar.getAttribute("aria-valuemax")) : null;
  console.log("a newer read added an aired episode", { summary, count,total });
  expect.soft(summary).toMatch(/^7 (of 7 aired episodes|episodes ticked)/);
  if (count !== null && total !== null) expect.soft(count).toBeLessThanOrEqual(total);
  await user.click(tab("Ratings"));
  const cellControl = screen.queryByRole("button", { name: "S3E1, 8.2" });
  console.log("newly aired rated cell", cellControl?.getAttribute("aria-label"), screen.queryByText(/of .* aired episodes rated/)?.textContent);
  expect(cellControl).toBeTruthy();
});


test.each([false, true])("the progress notation follows the current catalogue when a new season is visible (new catalogue first: %s)", async catalogueFirst => {
  // A fresher catalogue is carried by an older progress revision, as can happen with independent cache versions.
  const single:ShowView={...oneSeason,header:{...oneSeason.header,progressRevision:3,updatedAt:stamp(3)}};
  const newEpisode=episode(2,1,"New season premiere","2026-12-12",true);
  const olderWithNewCatalogue:ShowView={
    ...single,header:{...single.header,progressRevision:2,updatedAt:stamp(2)},
    seasons:[...single.seasons,{...watching.seasons[1],episodeCount:1,airedCount:1,airDate:"2026-12-12"}],
    airedCount:5,seasonCount:2,seasonCountAt:stamp(1000),catalogueAt:stamp(1000),completeAt:stamp(1000),ratingsGrid:{...single.ratingsGrid,columns:[{...column(1,single.openSeason!.episodes),fetchedAt:stamp(1000)},{...column(2,[{...newEpisode,ticked:false}]),fetchedAt:stamp(1000)}]},
  };
  vi.mocked(loadShowSeasonAction).mockResolvedValueOnce({ ...read(2,[newEpisode],4,stamp(1000)), seasonCount: 2 });
  const {user,rerender}=await renderShow(catalogueFirst ? olderWithNewCatalogue : single);
  await act(async()=>rerender(<ShowScreen show={catalogueFirst ? single : olderWithNewCatalogue}/>));
  await user.click(button("Season 2"));
  expect((await screen.findByRole<HTMLInputElement>("checkbox",{name:"S2E1 · New season premiere"})).checked).toBe(true);
  const heading=document.querySelector(".show-progress-title")?.textContent;
  console.log("newer season list with retained older one-season progress snapshot",{heading});
  expect(heading).toBe("Watched Up to S2E1");
});


test("the screenshot recipe can clear the rating", async () => {
  const {default:states}=await import("../ui-states.mjs");
  const recipe=states.find(state=>state.name==="show-empty-rating-take")!;
  const mock = recipe.mock![0];
  if (!("body" in mock)) throw new Error("Expected a streamed action reply");
  const reply = JSON.parse(mock.body.split("\n")[1].slice(2));
  vi.mocked(saveEntryFieldAction).mockResolvedValueOnce(reply);
  const page:ShowView={...oneSeason,header:{...oneSeason.header,take:null,progressRevision:0,headerRevision:0}};
  const {user}=await renderShow(page);
  await user.click(button("Your Rating, 9.1. Edit Rating"));
  await user.clear(screen.getByRole("textbox",{name:"Your Rating"}));
  await user.keyboard("{Enter}");
  await waitFor(()=>expect(saveEntryFieldAction).toHaveBeenCalledOnce());
  const displayed=screen.queryByRole("button",{name:/^Your Rating,/})?.getAttribute("aria-label");
  console.log("actual screenshot mock body after changing contract",{displayed,ready:recipe.ready});
  expect(button("Rate")).toBeTruthy();
});

test.each([false, true])("Next follows the freshest catalogue even when progress is newer than that page (catalogue first: %s)", async catalogueFirst => {
  const later = stamp(1000);
  const remaining = { ...seasonTwo[3], aired: true, airDate: "2026-12-12" };
  const corrected = [...seasonTwo.slice(0, 2), remaining];
  const progressPage: ShowView = { ...catalogue, header: { ...catalogue.header, ...version(3) } };
  const freshCatalogue: ShowView = {
    ...catalogue, header: { ...catalogue.header, ...version(2) },
    catalogueAt: later, completeAt: later,
    coverage: pageCoverage([tick(seasonOne[0])], later), ticks: [tick(seasonOne[0])], tickedCount: 1, progress: "S1E1", nextEpisode: seasonOne[1],
    openSeason: { ...catalogue.openSeason!, seasonNumber: 1, fetchedAt: later, episodes: [seasonOne[0], ...blank(seasonOne.slice(1))] },
    seasons: catalogue.seasons.map(season => season.seasonNumber === 2
      ? { ...season, fetchedAt: later, episodeCount: 3, catalogueEpisodes: corrected.map(({ id, episodeNumber, name, airDate, aired }) => ({ id, episodeNumber, name, airDate, aired })) }
      : season),
    ratingsGrid: { ...catalogue.ratingsGrid, columns: [column(1, seasonOne), { ...column(2, corrected), fetchedAt: later }] },
  };
  const { rerender } = await renderShow(catalogueFirst ? freshCatalogue : progressPage);
  await act(async () => rerender(<ShowScreen show={catalogueFirst ? progressPage : freshCatalogue} />));
  expect(button("Next: S2E4 Margins")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Next: S2E3 Attic Window" })).toBeNull();
  expect(screen.getByRole("progressbar").getAttribute("aria-valuemax")).toBe("6");
});

test.each([false, true])("a season removed by a complete catalogue cannot supply Next (new catalogue first: %s)", async catalogueFirst => {
  const later = stamp(1000);
  const fresh: ShowView = {
    ...catalogue, catalogueAt: later, completeAt: later, seasonCount: 1, seasonCountAt: later,
    seasons: catalogue.seasons.slice(0, 1), airedCount: 3, tickedCount: 3, progress: "Ep 3",
    ticks: seasonOne.map(tick),
    coverage: [...tickCoverage(seasonOne, later), ...seasonTwo.slice(0, 2).map(one => ({ tmdbEpisodeId: one.id, tick: null, observedAt: later }))],
    nextEpisode: null,
    openSeason: { seasonNumber: 1, fetchedAt: later, unavailable: false, episodes: seasonOne },
    ratingsGrid: { ...catalogue.ratingsGrid, columns: [{ ...column(1, ratedOne), fetchedAt: later }], favouriteEpisode: null },
  };
  const { rerender } = await renderShow(catalogueFirst ? fresh : catalogue);
  await act(async () => rerender(<ShowScreen show={catalogueFirst ? catalogue : fresh} />));
  expect(screen.queryByRole("button", { name: /^Next:/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Season 2" })).toBeNull();
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("3");
});
