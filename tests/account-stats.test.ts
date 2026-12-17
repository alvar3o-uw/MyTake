import { PGlite } from "@electric-sql/pglite";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as dal from "../lib/dal";
import { entries, episodeTicks, titles, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => viewer && { user: { id: viewer } } }));
vi.mock("../lib/db", () => ({ getDb: () => openDb() }));
vi.mock("../lib/tmdb", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tmdb")>();
  return {
    ...actual,
    getShowEpisodeLists: (...args: Parameters<typeof actual.getShowEpisodeLists>) => {
      // Vitest does not compile Next's remote cache directive. Replay the real
      // fetch-backed result for repeated cached reads in the warm-cache test.
      if (!replayCache || !args[1]?.cached) return actual.getShowEpisodeLists(...args);
      const key = JSON.stringify(args);
      const hit = replayCache.get(key);
      if (hit) return hit;
      const lists = actual.getShowEpisodeLists(...args);
      replayCache.set(key, lists);
      return lists;
    },
  };
});

const pg = new PGlite();
const db = drizzle(pg);
const openDb = vi.fn(() => db);
const owner = "stats-owner";
const other = "stats-other";
let viewer: string | null = owner;
let replayCache: Map<string, ReturnType<typeof import("../lib/tmdb").getShowEpisodeLists>> | undefined;
const fetchTmdb = vi.fn<typeof fetch>();
const realNow = performance.now.bind(performance);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const emptyHistogram = Array(11).fill(0);

async function entry(
  tmdbId: number, rating: number | null, fields: Partial<typeof entries.$inferInsert> = {},
) {
  const [row] = await db.insert(entries).values({
    userId: owner, mediaType: "tv", tmdbId, status: "watching", rating, ...fields,
  }).returning({ id: entries.id });
  return row.id;
}

async function title(tmdbId: number, fields: Partial<typeof titles.$inferInsert> = {}) {
  const name = "Show " + tmdbId;
  await db.insert(titles).values({
    tmdbId, mediaType: "tv", state: "ok", name, sortName: name.toLowerCase(),
    medium: "TV", isRomaji: false, refreshedAt: daysAgo(1), checkedAt: daysAgo(1), ...fields,
  });
}

function tick(entryId: string, tmdbEpisodeId: number, fields: Partial<typeof episodeTicks.$inferInsert> = {}) {
  return {
    entryId, tmdbEpisodeId, userId: owner, rating: 80,
    seasonNumber: 1, episodeNumber: 1, verifiedAt: daysAgo(1), ...fields,
  };
}

function tmdbFixture(input: Parameters<typeof fetch>[0]) {
  const url = new URL(String(input));
  const tmdbId = Number(url.pathname.match(/^\/3\/tv\/(\d+)$/)?.[1]);
  if (!tmdbId) throw new Error("Unexpected TMDB URL " + url.pathname);
  const seasons = Array.from({ length: 12 }, (_, index) => {
    const seasonNumber = index + 1;
    return {
      id: tmdbId * 100 + seasonNumber, season_number: seasonNumber, episode_count: 1,
      episodes: [{
        id: tmdbId * 100 + seasonNumber, season_number: seasonNumber, episode_number: 1,
        name: `Season ${seasonNumber} premiere`, air_date: "2023-01-01",
        still_path: seasonNumber === 1 ? "/premiere.jpg" : null,
      }],
    };
  });
  const appended = url.searchParams.get("append_to_response")?.split(",") ?? [];
  return Response.json({
    id: tmdbId, seasons: seasons.map(({ id, season_number, episode_count }) => ({ id, season_number, episode_count })),
    ...Object.fromEntries(seasons.filter((season) => appended.includes("season/" + season.season_number))
      .map((season) => ["season/" + season.season_number, season])),
  });
}

// One cached full-show read per show (debate O4) asks TMDB for all of the fixture's 12 seasons.
const fullShow = (...tmdbIds: number[]) =>
  tmdbIds.flatMap((tmdbId) => Array.from({ length: 12 }, (_, index) => `/3/tv/${tmdbId}/season/${index + 1}`)).sort();

function requestedSeasons() {
  return fetchTmdb.mock.calls.flatMap(([input]) => {
    const url = new URL(String(input));
    const seasons = url.searchParams.get("append_to_response");
    return seasons ? seasons.split(",").map((season) => `${url.pathname}/${season}`) : [];
  }).sort();
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values([
    { id: owner, name: "Owner", email: "owner@example.test" },
    { id: other, name: "Other", email: "other@example.test" },
  ]);
});

beforeEach(async () => {
  viewer = owner;
  openDb.mockClear();
  fetchTmdb.mockReset().mockImplementation(async (input) => tmdbFixture(input));
  vi.stubGlobal("fetch", fetchTmdb);
  vi.stubGlobal("performance", { now: realNow });
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  await db.delete(entries);
  await db.delete(titles);
});

afterEach(() => {
  replayCache = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await pg.close();
});

test("AC9 rejects a missing session before opening Postgres", async () => {
  viewer = null;
  await expect(dal.getAccountStats()).rejects.toBeInstanceOf(dal.UnauthorizedError);
  expect(openDb).not.toHaveBeenCalled();
});

test("AC9 AC10 AC13 counts owned titles once, computes rated averages and bins each medium", async () => {
  await title(1, { mediaType: "movie", medium: "Film" });
  await title(2);
  await title(3);
  await title(4, { medium: "Anime" });
  await title(5, { medium: "Anime" });
  await title(6, { mediaType: "movie", medium: "Film" });
  await title(7, { mediaType: "movie", medium: "Anime" });
  const show = await entry(2, 9);
  const foreign = await entry(2, 100, { userId: other, status: "watched" });
  await db.insert(episodeTicks).values([
    ...Array.from({ length: 26 }, (_, index) => tick(show, index + 1, { episodeNumber: index + 1, rating: 0 })),
    tick(foreign, 1, { userId: other, rating: 100 }),
    tick(show, 99, { userId: other, rating: 100 }),
    tick(foreign, 99, { rating: 100 }),
  ]);
  const film = await entry(1, 0, { mediaType: "movie", status: "watched" });
  await entry(3, 10);
  await entry(4, 99, { status: "watched" });
  await entry(5, 100, { status: "watched" });
  await entry(6, null, { mediaType: "movie", status: "watchlist" });
  await entry(7, null, { mediaType: "movie", status: "watching" });

  const stats = await dal.getAccountStats();
  expect(stats.statusCounts).toEqual({ watchlist: 1, watching: 3, watched: 3 });
  expect(stats.episodeRatings).toEqual({ count: 26, averageRating: 0 });
  expect(stats.views).toMatchObject({
    all: { count: 7, averageRating: 44, histogram: [2, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1] },
    film: {
      count: 2, averageRating: 0, histogram: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], topEpisodes: [],
      topTitles: [{ entryId: film, mediaType: "movie", rating: 0 }],
    },
    tv: { count: 2, averageRating: 10, histogram: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    anime: { count: 3, averageRating: 100, histogram: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1] },
  });
  expect(stats.views.all.topEpisodes.map(({ entryId }) => entryId)).toEqual(Array(5).fill(show));

  viewer = other;
  const foreignStats = await dal.getAccountStats();
  expect(foreignStats.statusCounts).toEqual({ watchlist: 0, watching: 0, watched: 1 });
  expect(foreignStats.episodeRatings).toEqual({ count: 1, averageRating: 100 });
  expect(foreignStats.views.all.topEpisodes).toMatchObject([{ entryId: foreign, tmdbEpisodeId: 1, rating: 100 }]);
  expect(foreignStats.views.all.topTitles).toMatchObject([{ entryId: foreign, rating: 100 }]);
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("AC11 AC13 title rankings use library sort names then entry IDs, putting unavailable ties last", async () => {
  await title(11, { name: "Zulu", sortName: "alpha" });
  await title(12, { name: "Beta", sortName: "beta", year: 1999 });
  await title(13, { name: "Béta", sortName: "beta", year: 2020 });
  await title(14, { name: "Gamma", sortName: "gamma", medium: "Anime" });
  await title(15, { name: "Delta", sortName: "delta", refreshedAt: daysAgo(151) });
  await db.insert(titles).values({ mediaType: "tv", tmdbId: 16, state: "pending" });
  const alpha = await entry(11, 90);
  const betaLater = await entry(12, 90, { id: "b" });
  const betaEarlier = await entry(13, 90, { id: "a" });
  const anime = await entry(14, 90);
  const expired = await entry(15, 90, { id: "0" });
  const pending = await entry(16, 90, { id: "1" });
  const uncopied = await entry(17, 100);

  const { views } = await dal.getAccountStats();
  expect(views.all.topTitles.map(({ entryId, name }) => [entryId, name])).toEqual([
    [uncopied, "Title unavailable right now"], [alpha, "Zulu"], [betaEarlier, "Béta"],
    [betaLater, "Beta"], [anime, "Gamma"],
  ]);
  expect(views.tv.topTitles.map(({ entryId }) => entryId)).toEqual([alpha, betaEarlier, betaLater]);
  expect(views.anime.topTitles).toMatchObject([{ entryId: anime, mediaType: "tv" }]);
  expect(views.all.count).toBe(7);
  expect(views.tv.count).toBe(3);

  await db.update(entries).set({ rating: 95 }).where(inArray(entries.id, [expired, pending]));
  const unavailableStats = await dal.getAccountStats();
  expect(unavailableStats.views.all.topTitles.slice(1, 3)).toMatchObject([
    { entryId: expired, name: "Title unavailable right now" },
    { entryId: pending, name: "Title unavailable right now" },
  ]);
  expect(unavailableStats.views.tv.topTitles.map(({ entryId }) => entryId)).toEqual([alpha, betaEarlier, betaLater]);
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("AC12 AC13 episode rankings filter copies and break fifth-place ties by show, season and episode", async () => {
  await title(21, { name: "Zulu", sortName: "alpha" });
  await title(22, { name: "Beta", sortName: "beta", medium: "Anime" });
  await title(23, { refreshedAt: daysAgo(151) });
  await db.insert(titles).values({ mediaType: "tv", tmdbId: 24, state: "pending" });
  const alpha = await entry(21, null);
  const beta = await entry(22, null);
  const expired = await entry(23, null);
  const pending = await entry(24, null);
  await db.insert(episodeTicks).values([
    tick(beta, 8, { rating: 90 }),
    tick(alpha, 7, { seasonNumber: 2, episodeNumber: 3, rating: 90 }),
    tick(alpha, 6, { seasonNumber: 2, episodeNumber: 2, rating: 90 }),
    tick(alpha, 5, { seasonNumber: 2, rating: 90 }),
    tick(alpha, 4, { episodeNumber: 3, rating: 90 }),
    tick(alpha, 3, { episodeNumber: 2, rating: 90 }),
    tick(beta, 2, { episodeNumber: 2, rating: 95 }),
    tick(expired, 20, { rating: 100 }),
    tick(pending, 21, { rating: 100 }),
    tick(alpha, 22, { verifiedAt: daysAgo(151), rating: 100 }),
    tick(alpha, 23, { missingAt: daysAgo(1), rating: 100 }),
    tick(alpha, 24, { seasonNumber: null, episodeNumber: null, verifiedAt: null, rating: 100 }),
    tick(alpha, 25, { rating: null }),
  ]);

  const { episodeRatings, views } = await dal.getAccountStats();
  expect(episodeRatings).toEqual({ count: 12, averageRating: 95 });
  expect(views.all.topEpisodes.map(({ tmdbEpisodeId }) => tmdbEpisodeId)).toEqual([2, 3, 4, 5, 6]);
  expect(views.tv.topEpisodes.map(({ tmdbEpisodeId }) => tmdbEpisodeId)).toEqual([3, 4, 5, 6, 7]);
  expect(views.anime.topEpisodes).toMatchObject([
    { entryId: beta, showName: "Beta", tmdbId: 22, tmdbEpisodeId: 2, seasonNumber: 1, episodeNumber: 2, rating: 95 },
    { entryId: beta, tmdbEpisodeId: 8, episodeNumber: 1, rating: 90 },
  ]);
  expect(views.film.topEpisodes).toEqual([]);
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("AC9 AC10 AC14 empty and unrated libraries return zero buckets and need no TMDB calls", async () => {
  const empty = { count: 0, averageRating: null, histogram: emptyHistogram, topTitles: [], topEpisodes: [] };
  const stats = await dal.getAccountStats();
  expect(stats).toEqual({
    statusCounts: { watchlist: 0, watching: 0, watched: 0 }, episodeRatings: { count: 0, averageRating: null },
    views: { all: empty, film: empty, tv: empty, anime: empty },
  });
  await expect(dal.getEpisodeNames(stats.views.all.topEpisodes)).resolves.toEqual([]);

  await title(30, { mediaType: "movie", medium: "Film" });
  await entry(30, null, { mediaType: "movie", status: "watchlist" });
  const filmOnly = await dal.getAccountStats();
  expect(filmOnly.views.all).toEqual({ ...empty, count: 1 });
  expect(filmOnly.views.film).toEqual({ ...empty, count: 1 });
  await expect(dal.getEpisodeNames(filmOnly.views.film.topEpisodes)).resolves.toEqual([]);
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("AC12 AC13 cold and warm enrichment deduplicates seasons across views and preserves numbers on a miss", async () => {
  replayCache = new Map();
  await title(31);
  const show = await entry(31, null);
  await db.insert(episodeTicks).values([
    tick(show, 3101, { rating: 95 }),
    tick(show, 3102, { seasonNumber: 2, rating: 90 }),
    tick(show, 3999, { seasonNumber: 2, episodeNumber: 5, rating: 85 }),
  ]);
  const { views } = await dal.getAccountStats();
  const rows = [...views.all.topEpisodes, ...views.tv.topEpisodes];
  const cold = await dal.getEpisodeNames(rows);
  const expected = [
    { ...rows[0], name: "Season 1 premiere", stillUrl: "https://image.tmdb.org/t/p/w300/premiere.jpg" },
    { ...rows[1], name: "Season 2 premiere", stillUrl: null },
    { ...rows[2], name: null, stillUrl: null },
  ];
  expect(cold).toEqual([...expected, ...expected]);
  expect(cold[2]).toMatchObject({ seasonNumber: 2, episodeNumber: 5 });
  expect(requestedSeasons()).toEqual(fullShow(31));
  fetchTmdb.mockClear();
  await expect(dal.getEpisodeNames(rows)).resolves.toEqual(cold);
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("AC12 enrichment caps distinct season lookups at ten and reads each show once", async () => {
  const rows = Array.from({ length: 11 }, (_, index) => ({
    tmdbId: 32, tmdbEpisodeId: 3201 + index, seasonNumber: index + 1, episodeNumber: 1,
  }));
  const result = await dal.getEpisodeNames(rows);
  expect(requestedSeasons()).toEqual(fullShow(32));
  expect(result.slice(0, 10).every(({ name }) => name !== null)).toBe(true);
  expect(result[10]).toEqual({ ...rows[10], name: null, stillUrl: null });
});

test("AC12 a stalled season has a 2.5 s budget while stats and other enrichment remain available", async () => {
  await title(33);
  await title(34);
  const stalledShow = await entry(33, null);
  const fastShow = await entry(34, null);
  await db.insert(episodeTicks).values([tick(stalledShow, 3301), tick(fastShow, 3401)]);
  const stats = await dal.getAccountStats();
  const rows = stats.views.all.topEpisodes;
  expect(fetchTmdb).not.toHaveBeenCalled();

  const stalled = Promise.withResolvers<Response>();
  fetchTmdb.mockImplementation(async (input) => {
    const url = new URL(String(input));
    return url.pathname === "/3/tv/33" && url.searchParams.has("append_to_response")
      ? stalled.promise : tmdbFixture(input);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const done = vi.fn();
  const pending = dal.getEpisodeNames(rows).then(done);
  try {
    await vi.advanceTimersByTimeAsync(2499);
    expect(done).not.toHaveBeenCalled();
    expect(requestedSeasons()).toEqual(fullShow(33, 34));
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith([
      { ...rows[0], name: null, stillUrl: null },
      { ...rows[1], name: "Season 1 premiere", stillUrl: "https://image.tmdb.org/t/p/w300/premiere.jpg" },
    ]);
  } finally {
    stalled.resolve(new Response(null, { status: 503 }));
    await pending;
  }
});
