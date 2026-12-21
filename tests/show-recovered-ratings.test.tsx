import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { loadShowSeasonAction, rateEpisodeAction } from "@/app/actions/entries";
import type { ShowView } from "@/app/shows/[id]/types";
import { renderShow } from "./render-show";
import { seasonFetchedAt, seasonOne, seasonTwo, SHOW_ID, tmdbDown, watching, seasonReadFields } from "./show-fixtures";

vi.mock("@/app/actions/entries", async () => ({
  ...(await import("./show-action-mocks")).mockShowActions(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

beforeEach(() => { vi.resetAllMocks(); });

test("AC3 a season recovered on demand supplies its Ratings column and saved ratings", async () => {
  const partial: ShowView = {
    ...watching,
    seasons: [{ ...watching.seasons[0], aired: false, airedCount: null }, ...watching.seasons.slice(1)],
    airedCount: null,
    ratingsGrid: {
      ...watching.ratingsGrid,
      columns: [
        { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: true, cells: [] },
        { seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, cells: seasonTwo.map(episode => ({
          tmdbEpisodeId: episode.id, episodeNumber: episode.episodeNumber, state: episode.aired ? "unrated" : "unaired", rating: null,
        })) },
      ],
    },
  };
  vi.mocked(loadShowSeasonAction).mockResolvedValueOnce({ ...seasonReadFields,
    seasonNumber: 1, unavailable: false, progressRevision: 1, fetchedAt: new Date(+seasonFetchedAt + 1000),
    episodes: [{ ...seasonOne[0], rating: 82 }, ...seasonOne.slice(1)],
  });
  vi.mocked(rateEpisodeAction).mockResolvedValueOnce({
    ok: true, entry: {
      id: SHOW_ID, userId: "u1", mediaType: "tv", tmdbId: watching.header.tmdbId, status: "watching",
      rating: watching.header.rating, take: watching.header.take, progressRevision: 2, headerRevision: 0, favouriteEpisodeTmdbId: 1201, favouriteSeasonTmdbId: null,
      createdAt: watching.header.updatedAt, updatedAt: new Date(+watching.header.updatedAt + 1),
    },
  });

  const { user } = await renderShow(partial);
  await user.click(screen.getByRole("button", { name: "Season 1" }));
  expect(await screen.findByRole("button", { name: "S1E1 Rating, 8.2. Edit Rating" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Rate S1E3" }));
  await user.type(within(screen.getByRole("dialog")).getByRole("textbox"), "6.1{Enter}");
  await waitFor(() => expect(screen.getByRole("button", { name: "S1E3 Rating, 6.1. Edit Rating" })).toBeTruthy());
  await user.click(screen.getByRole("tab", { name: "Ratings" }));

  const table = within(screen.getByRole("table", { name: "Episode Ratings" }));
  expect(table.queryByText("List unavailable")).toBeNull();
  expect(table.getByRole("button", { name: "S1E1, 8.2" })).toBeTruthy();
  expect(table.getByRole("button", { name: "S1E3, 6.1" })).toBeTruthy();
  expect(table.getByRole("columnheader", { name: /S1.*Season 8.8/ })).toBeTruthy();
});

test("AC6 a hidden favourite copy has no star on its usable read-only rating", async () => {
  const { user } = await renderShow({
    ...tmdbDown,
    ticks: [{ tmdbEpisodeId: 21, seasonNumber: 2, episodeNumber: 28 }],
    tickedCount: 1,
    ratingsGrid: {
      source: "copies",
      favouriteEpisode: { tmdbEpisodeId: 21, seasonNumber: null, episodeNumber: null, name: null },
      favouriteSeason: null,
      columns: [{ seasonNumber: 2, firstEpisodeNumber: 28, unavailable: false, cells: [
        { tmdbEpisodeId: 21, episodeNumber: 28, state: "rated", rating: 86 },
      ] }],
    },
  });
  await user.click(screen.getByRole("tab", { name: "Ratings" }));
  const cell = within(screen.getByRole("table", { name: "Episode Ratings" })).getByRole("cell");
  expect(cell.textContent).toBe("8.6");
  expect(cell.getAttribute("aria-label")).toBe("S2E28, 8.6");
  expect(cell.querySelector("svg")).toBeNull();
});
