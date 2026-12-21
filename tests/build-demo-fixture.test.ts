import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildDemoFixture, type DemoSource } from "../tools/build-demo-fixture";

vi.mock("server-only", () => ({}));

const makeSource = (): DemoSource => ({
  asOf: "2026-12-17",
  entries: [{
    title: "Paper Lantern", mediaType: "tv", tmdbId: 101, status: "watching", rating: 86, take: null,
    episodes: { seasons: [1], rated: true }, seasonRatings: { 1: 90 }, favouriteEpisode: [1, 2],
  }],
});

const episode = (number: number, airDate: string | null) => ({
  id: 2000 + number, name: "Episode", season_number: 1, episode_number: number, air_date: airDate,
});
let airingStatus: string;

beforeEach(() => {
  airingStatus = "Returning Series";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "fake-token");
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.pathname !== "/3/tv/101") return new Response(null, { status: 404 });
    return Response.json({
      id: 101, original_name: "Paper Lantern", original_language: "ja", origin_country: ["JP"],
      genres: [{ id: 16 }], translations: { translations: [] }, alternative_titles: { results: [] },
      seasons: [{ id: 1001, season_number: 1, episode_count: 4, air_date: "2026-01-01" }],
      status: airingStatus,
      "season/1": { id: 1001, season_number: 1, episodes: [
        episode(1, "2026-01-01"), episode(2, "2026-12-17"), episode(3, "2027-01-01"), episode(4, null),
      ] },
    });
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("records when TMDB was read, even if the build finishes later", async () => {
  const respond = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (...args) => {
    vi.setSystemTime(new Date("2026-12-18T10:01:00Z"));
    return respond(...args);
  });
  expect(await buildDemoFixture(makeSource())).toMatchObject({ observedAt: "2026-12-18T10:00:00.000Z" });
});

test("maps the app medium and ticks only episodes aired by the snapshot date, including unrated ticks", async () => {
  const source = makeSource();
  source.entries[0].episodes = { seasons: [1], rated: false };
  delete source.entries[0].favouriteEpisode;
  const { entries: [entry] } = await buildDemoFixture(source);
  expect(entry.medium).toBe("Anime");
  expect(entry.ticks).toEqual([
    { tmdbEpisodeId: 2001, seasonNumber: 1, episodeNumber: 1, rating: null },
    { tmdbEpisodeId: 2002, seasonNumber: 1, episodeNumber: 2, rating: null },
  ]);
  expect(entry.seasonRatings).toEqual([{ tmdbSeasonId: 1001, seasonNumber: 1, rating: 90 }]);
});

test("reproduces season-based ratings and makes the favourite the highest rated episode", async () => {
  const source = makeSource();
  const first = await buildDemoFixture(source);
  expect(JSON.stringify(await buildDemoFixture(source))).toBe(JSON.stringify(first));
  const [entry] = first.entries;
  expect(entry.favouriteEpisode).toEqual({ tmdbEpisodeId: 2002, seasonNumber: 1, episodeNumber: 2 });
  expect(entry.ticks).toHaveLength(2);
  for (const { rating } of entry.ticks) {
    expect(Number.isInteger(rating)).toBe(true);
    expect(rating).toBeGreaterThanOrEqual(82);
    expect(rating).toBeLessThanOrEqual(98);
  }
  expect(entry.ticks[1].rating).toBeGreaterThan(entry.ticks[0].rating!);
});

test("rejects an explicitly requested missing episode or season", async () => {
  const source = makeSource();
  source.entries[0].episodes = { seasons: [1], through: [1, 5], rated: true };
  await expect(buildDemoFixture(source)).rejects.toThrow(/Paper Lantern.*S1E5/);
  source.entries[0].episodes = { seasons: [3], rated: true };
  await expect(buildDemoFixture(source)).rejects.toThrow(/Paper Lantern.*S3/);
});

test("rejects a Caught up row when TMDB says the show ended", async () => {
  const source = makeSource();
  source.entries[0].status = "watched";
  source.entries[0].progress = "caughtUp";
  airingStatus = "Ended";
  await expect(buildDemoFixture(source)).rejects.toThrow(/Paper Lantern.*Ended/);
});
