// An open Ratings-table editor belongs to one episode: when a refreshed catalogue puts a different episode in its cell,
// the editor closes with its draft instead of saving that draft for the new episode.
import { act, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { rateEpisodeAction } from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";
import { seasonFetchedAt, seasonTwo, SHOW_ID, watching, ratedEntry, tickCoverage, favourites } from "./show-fixtures";
import { renderShow } from "./render-show";

vi.mock("@/app/actions/entries", async () => ({
  ...(await import("./show-action-mocks")).mockShowActions(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(),
  saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const rateEpisode = vi.mocked(rateEpisodeAction);

type Episode = (typeof seasonTwo)[number];
const cell = (one: Episode) => ({
  tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, rating: null,
  state: one.aired ? "unrated" as const : "unaired" as const,
});
const view = (episodes: Episode[], fetchedAt: Date): ShowView => ({
  ...watching,
  openSeason: { ...watching.openSeason!, fetchedAt, episodes },
  ratingsGrid: {
    source: "catalogue",
    columns: [{ seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, fetchedAt, cells: episodes.map(cell) }],
    favouriteEpisode: null, favouriteSeason: null,
  },
});

test("a refresh that swaps the open cell's episode closes the editor without saving for the new episode", async () => {
  const [first, second, third, ...rest] = seasonTwo;
  const { user, rerender } = await renderShow(view(seasonTwo, seasonFetchedAt));
  await user.click(screen.getByRole("tab", { name: "Ratings" }));
  await user.click(screen.getByRole("button", { name: `S2E2, not rated` }));
  const editor = screen.getByRole("dialog", { name: `S2E2 · ${second.name}` });
  await user.type(within(editor).getByRole("textbox"), "8.5");

  // The refreshed catalogue swaps E2 and E3: episode 1202 is now E3, 1203 is now E2.
  const swapped = [first, { ...third, episodeNumber: 2 }, { ...second, episodeNumber: 3 }, ...rest];
  await act(async () => rerender(<ShowScreen show={view(swapped, new Date(+seasonFetchedAt + 1000))} />));

  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{Enter}");
  expect(rateEpisode).not.toHaveBeenCalled();
});

test("an editor opened by keyboard hands focus to its episode's moved cell, or to the Ratings tab when it is gone", async () => {
  const [first, second, third, ...rest] = seasonTwo;
  const { user, rerender } = await renderShow(view(seasonTwo, seasonFetchedAt));
  await user.click(screen.getByRole("tab", { name: "Ratings" }));
  const openByKeyboard = async (name: string) => {
    screen.getByRole("button", { name }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog")).toBeTruthy();
  };

  // Episode 1202 moves from E2 to E3: focus follows it to its new cell.
  await openByKeyboard("S2E2, not rated");
  const swapped = [first, { ...third, episodeNumber: 2 }, { ...second, episodeNumber: 3 }, ...rest];
  await act(async () => rerender(<ShowScreen show={view(swapped, new Date(+seasonFetchedAt + 1000))} />));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "S2E3, not rated" }));

  // Episode 1202 leaves the catalogue: focus goes to the Ratings tab, never the page body.
  await openByKeyboard("S2E3, not rated");
  const gone = [first, { ...third, episodeNumber: 2 }, ...rest];
  await act(async () => rerender(<ShowScreen show={view(gone, new Date(+seasonFetchedAt + 2000))} />));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Ratings" }));
});

test("an earlier editor's late save leaves the next open editor's focus alone: it still follows its own episode", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof rateEpisodeAction>>>();
  rateEpisode.mockReturnValueOnce(save.promise);
  const [first, second, third, ...rest] = seasonTwo;
  const { user, rerender } = await renderShow(view(seasonTwo, seasonFetchedAt));
  await user.click(screen.getByRole("tab", { name: "Ratings" }));
  screen.getByRole("button", { name: "S2E2, not rated" }).focus();
  await user.keyboard("{Enter}");
  await user.type(within(screen.getByRole("dialog")).getByRole("textbox"), "8.5{Enter}");
  expect(rateEpisode).toHaveBeenCalledOnce();

  // Episode 1202 moves while its save is out, and the user opens episode 1201's editor.
  const moved = [first, { ...third, episodeNumber: 2 }, { ...second, episodeNumber: 3 }, ...rest];
  await act(async () => rerender(<ShowScreen show={view(moved, new Date(+seasonFetchedAt + 1000))} />));
  screen.getByRole("button", { name: "S2E1, not rated" }).focus();
  await user.keyboard("{Enter}");
  await act(async () => save.resolve({ ok: true, entry: ratedEntry({ progressRevision: 2, ...favourites(null, null) }), coverage: tickCoverage([second]) }));
  expect(screen.getByRole("dialog", { name: `S2E1 · ${first.name}` })).toBeTruthy();

  const again = [{ ...third, episodeNumber: 1 }, { ...first, episodeNumber: 2 }, { ...second, episodeNumber: 3 }, ...rest];
  await act(async () => rerender(<ShowScreen show={view(again, new Date(+seasonFetchedAt + 2000))} />));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "S2E2, not rated" }));
});

test("an editor removed while focus is elsewhere never pulls focus back on a later refresh", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof rateEpisodeAction>>>();
  rateEpisode.mockReturnValueOnce(save.promise);
  const [first, second, third, ...rest] = seasonTwo;
  const { user, rerender } = await renderShow(view(seasonTwo, seasonFetchedAt));
  await user.click(screen.getByRole("tab", { name: "Ratings" }));
  screen.getByRole("button", { name: "S2E2, not rated" }).focus();
  await user.keyboard("{Enter}");
  await user.type(within(screen.getByRole("dialog")).getByRole("textbox"), "8.5{Enter}");
  await user.click(screen.getByRole("button", { name: /^Your Take:/ }));
  const take = screen.getByRole("textbox", { name: "Your Take" });

  const moved = view([first, { ...third, episodeNumber: 2 }, { ...second, episodeNumber: 3 }, ...rest], new Date(+seasonFetchedAt + 1000));
  await act(async () => rerender(<ShowScreen show={moved} />));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(take);

  await user.click(screen.getByRole("heading", { name: "Paper Maze" }));
  expect(document.activeElement).toBe(document.body);
  await act(async () => rerender(<ShowScreen show={{ ...moved }} />));
  expect(document.activeElement).toBe(document.body);
  await act(async () => save.resolve({ ok: false, error: "entry-not-found" }));
});
