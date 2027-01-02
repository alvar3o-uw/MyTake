import { screen, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { hasAired } from "@/lib/show-progress";
import { getShowCatalog } from "@/lib/tmdb";
import { requestTmdb } from "@/lib/tmdb/request";
import { renderShow } from "./render-show";
import { seasonTwo, watching } from "./show-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/cache.js", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("@vercel/functions", () => ({ getCache: () => ({ get: vi.fn(), set: vi.fn() }) }));
vi.mock("@/lib/tmdb/request", () => ({ requestTmdb: vi.fn(), TmdbError: Error }));
vi.mock("@/app/actions/entries", async () => (await import("./show-action-mocks")).mockShowActions());
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${watching.header.id}`,
}));

test("Show impossible air dates as not announced", async () => {
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "test");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const id = watching.header.tmdbId;
  const dates = ["2024-02-29", "2026-13-45", "0000-00-00", "2026-02-30"];
  const episodes = seasonTwo.map(({ id, name, episodeNumber }, index) => ({
    id, name, season_number: 2, episode_number: episodeNumber, air_date: dates[index],
  }));
  vi.mocked(requestTmdb)
    .mockResolvedValueOnce({ id, seasons: [{ id: 702, season_number: 2, episode_count: 4 }] })
    .mockResolvedValueOnce({ id, "season/2": { season_number: 2, episodes } });

  const { lists } = await getShowCatalog(id);
  await renderShow({
    ...watching,
    openSeason: {
      ...lists[0], unavailable: false,
      episodes: lists[0].episodes.map(episode => ({
        ...episode, aired: hasAired(episode.airDate, "2026-12-12"), ticked: false, rating: null,
      })),
    },
  });

  for (const { name, episodeNumber } of seasonTwo) {
    const row = screen.getByRole("checkbox", { name: `S2E${episodeNumber} · ${name}` }).closest("li")!;
    expect(within(row).getByText(episodeNumber === 1 ? "Feb 29, 2024" : "Air date not announced")).toBeTruthy();
  }
});
