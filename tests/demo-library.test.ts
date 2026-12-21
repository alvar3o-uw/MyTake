import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import fixture from "../fixtures/demo-library.json";
import { getShow } from "../lib/dal";
import { entries, episodeTicks, seasonRatings, titles, user } from "../lib/db/schema";
import { admitDemo } from "../lib/demo";
import { getShowCatalog } from "../lib/tmdb";
import type { DemoFixture } from "../tools/build-demo-fixture";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: viewer }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/tmdb", { spy: true });

let db: ReturnType<typeof drizzle>;
let viewer: typeof user.$inferSelect;
let library: DemoFixture["entries"];
const find = (tmdbId: number) => library.find(entry => entry.tmdbId === tmdbId)!;

beforeAll(() => {
  const fixture: DemoFixture = JSON.parse(readFileSync(new URL("../fixtures/demo-library.json", import.meta.url), "utf8"));
  expect(Object.keys(fixture)).toEqual(["observedAt", "entries"]);
  expect(fixture).toMatchObject({ observedAt: "2026-12-17T17:36:28Z" });
  library = fixture.entries;
});

test("AC16 includes 50–75 titles, a second page, every status on every medium, and unrated titles", () => {
  expect(library.length).toBeGreaterThanOrEqual(50);
  expect(library.length).toBeLessThanOrEqual(75);
  expect(library.length).toBeGreaterThan(24);
  for (const medium of ["Film", "TV", "Anime"]) {
    for (const status of ["watchlist", "watching", "watched"]) {
      expect(library.filter(entry => entry.medium === medium && entry.status === status).length).toBeGreaterThan(0);
    }
  }
  for (const status of ["watching", "watched"]) {
    expect(library.filter(entry => entry.status === status && entry.rating === null).length).toBeGreaterThan(0);
  }
});

test("AC16 fills every title rating bar, including 10.0, below 1.0, and ties", () => {
  const ratings = library.flatMap(({ rating }) => rating === null ? [] : [rating]);
  expect([...new Set(ratings.map(rating => Math.floor(rating / 10)))].sort((a, b) => a - b))
    .toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(ratings.filter(rating => rating === 100).length).toBeGreaterThanOrEqual(2);
  expect(ratings.some(rating => rating < 10)).toBe(true);
  expect(new Set(ratings).size).toBeLessThan(ratings.length);
});

test("AC16 has at least 10 rated shows and 500 rated episodes, with long, short and anime grids", () => {
  expect(library.filter(({ ticks }) => ticks.some(({ rating }) => rating !== null)).length).toBeGreaterThanOrEqual(10);
  expect(library.flatMap(({ ticks }) => ticks).filter(({ rating }) => rating !== null).length).toBeGreaterThanOrEqual(500);
  for (const [id, medium, episodes, seasons] of [[1398, "TV", 86, 6], [87108, "TV", 5, 1], [1429, "Anime", 87, 4]] as const) {
    const entry = find(id);
    expect(entry.medium).toBe(medium);
    expect(entry.ticks).toHaveLength(episodes);
    expect(entry.ticks.every(({ rating }) => rating !== null)).toBe(true);
    expect(new Set(entry.ticks.map(({ seasonNumber }) => seasonNumber)).size).toBe(seasons);
  }
});

test("AC16 includes mid-season, the approved Caught up rows and the sweep's New season state", () => {
  const severance = find(95396);
  expect(severance.status).toBe("watching");
  expect(severance.ticks.at(-1)).toMatchObject({ seasonNumber: 2, episodeNumber: 5 });
  expect(severance.sweepNewSeason).toBeNull();
  for (const [id, episodes] of [[100088, 16], [126308, 10]]) {
    expect(find(id).status).toBe("watched");
    expect(find(id).ticks).toHaveLength(episodes);
  }
  const bear = find(136315);
  expect(bear.status).toBe("watching");
  expect(bear.sweepNewSeason).toBe(true);
  expect(bear.ticks.at(-1)?.seasonNumber).toBe(4);
  expect(bear.ticks.every(({ rating }) => rating !== null)).toBe(true);
});

test("AC16 includes mixed episode ratings, season ratings on most rated shows, and a tied favourite season", () => {
  const robot = find(62560).ticks;
  expect(robot).toHaveLength(45);
  expect(robot.filter(({ seasonNumber, rating }) => seasonNumber === 1 && rating !== null)).toHaveLength(10);
  expect(robot.filter(({ seasonNumber, rating }) => seasonNumber > 1 && rating !== null)).toHaveLength(8);
  expect(robot.filter(({ rating }) => rating === null)).toHaveLength(27);
  for (const season of [2, 3, 4]) {
    expect(robot.some(({ seasonNumber, rating }) => seasonNumber === season && rating !== null)).toBe(true);
    expect(robot.some(({ seasonNumber, rating }) => seasonNumber === season && rating === null)).toBe(true);
  }
  const ratedShows = library.filter(({ ticks }) => ticks.some(({ rating }) => rating !== null));
  expect(ratedShows.filter(entry => entry.seasonRatings.length > 0).length).toBeGreaterThan(ratedShows.length / 2);
  const breakingBad = find(1396);
  expect(breakingBad.seasonRatings.filter(({ rating }) => rating === 98)).toHaveLength(2);
  expect(breakingBad.favouriteSeason?.seasonNumber).toBe(5);
});

test("AC16 covers all favourite combinations and short, near-limit and absent takes", () => {
  expect(new Set(library.filter(({ mediaType, status }) => mediaType === "tv" && status !== "watchlist")
    .map(({ favouriteEpisode, favouriteSeason }) => `${Boolean(favouriteEpisode)}/${Boolean(favouriteSeason)}`)))
    .toEqual(new Set(["true/false", "false/true", "true/true", "false/false"]));
  expect(library.some(({ take }) => take !== null && take.length < 40)).toBe(true);
  expect(library.some(({ take }) => take !== null && take.length >= 450 && take.length <= 500)).toBe(true);
  expect(library.some(({ take, status }) => take === null && status !== "watchlist")).toBe(true);
  expect(library.filter(({ status }) => status === "watchlist").every(({ take }) => take === null)).toBe(true);
});

test("every fixture row uses only approved fields and accepts verified copies under the migrated schema", async () => {
  const pg = new PGlite();
  const db = drizzle(pg);
  const userId = "demo-fixture-test";
  const verifiedAt = new Date("2026-12-17T00:00:00Z");
  try {
    await migrate(db, { migrationsFolder: "drizzle" });
    await db.insert(user).values({ id: userId, name: "Demo fixture test", email: "demo-fixture@example.test" });
    for (const entry of library) {
      const { medium, ticks, seasonRatings: ratings, favouriteEpisode, favouriteSeason, ...fields } = entry;
      expect(Object.keys(fields).sort()).toEqual(["mediaType", "rating", "status", "sweepNewSeason", "take", "tmdbId"]);
      expect(medium).toMatch(fields.mediaType === "movie" ? /^(Film|Anime)$/ : /^(TV|Anime)$/);
      expect(Number.isInteger(fields.tmdbId)).toBe(true);
      expect(fields.rating === null || Number.isInteger(fields.rating)).toBe(true);
      if (fields.mediaType !== "tv" || fields.status === "watchlist") {
        expect(ticks).toHaveLength(0);
        expect(ratings).toHaveLength(0);
      }
      if (favouriteEpisode) {
        expect(Object.keys(favouriteEpisode).sort()).toEqual(["episodeNumber", "seasonNumber", "tmdbEpisodeId"]);
        expect(ticks).toContainEqual({ ...favouriteEpisode, rating: Math.max(...ticks.flatMap(({ rating }) => rating === null ? [] : [rating])) });
      }
      if (favouriteSeason) {
        expect(Object.keys(favouriteSeason).sort()).toEqual(["seasonNumber", "tmdbSeasonId"]);
        expect(ratings.some(({ tmdbSeasonId, seasonNumber }) =>
          tmdbSeasonId === favouriteSeason.tmdbSeasonId && seasonNumber === favouriteSeason.seasonNumber)).toBe(true);
      }

      const [{ id: entryId }] = await db.insert(entries).values({
        ...fields, userId,
        favouriteEpisodeTmdbId: favouriteEpisode?.tmdbEpisodeId,
        favouriteEpisodeSeason: favouriteEpisode?.seasonNumber,
        favouriteEpisodeNumber: favouriteEpisode?.episodeNumber,
        favouriteEpisodeVerifiedAt: favouriteEpisode ? verifiedAt : null,
        favouriteEpisodeObservedAt: favouriteEpisode ? verifiedAt : null,
        favouriteSeasonTmdbId: favouriteSeason?.tmdbSeasonId,
        favouriteSeasonNumber: favouriteSeason?.seasonNumber,
        favouriteSeasonVerifiedAt: favouriteSeason ? verifiedAt : null,
        favouriteSeasonObservedAt: favouriteSeason ? verifiedAt : null,
      }).returning({ id: entries.id });

      for (const tick of ticks) {
        expect(Object.keys(tick).sort()).toEqual(["episodeNumber", "rating", "seasonNumber", "tmdbEpisodeId"]);
        expect([tick.tmdbEpisodeId, tick.seasonNumber, tick.episodeNumber].every(Number.isInteger)).toBe(true);
        expect(tick.rating === null || Number.isInteger(tick.rating)).toBe(true);
      }
      for (const rating of ratings) {
        expect(Object.keys(rating).sort()).toEqual(["rating", "seasonNumber", "tmdbSeasonId"]);
        expect([rating.tmdbSeasonId, rating.seasonNumber, rating.rating].every(Number.isInteger)).toBe(true);
      }
      if (ticks.length) await db.insert(episodeTicks).values(ticks.map(tick => ({ ...tick, entryId, userId, verifiedAt })));
      if (ratings.length) await db.insert(seasonRatings).values(ratings.map(rating => ({ ...rating, entryId, userId, verifiedAt })));
    }
  } finally {
    await pg.close();
  }
}, 15_000);

describe("demo copy freshness", () => {
  const pg = new PGlite();
  const tmdbId = 136315;

  beforeAll(async () => {
    db = drizzle(pg);
    await migrate(db, { migrationsFolder: "drizzle" });
  });

  beforeEach(async () => {
    await pg.exec('TRUNCATE "user", demo_admission, titles CASCADE');
    vi.stubEnv("DEMO_ENABLED", "true");
    vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "fixture token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.mocked(getShowCatalog).mockClear();
  });

  afterAll(async () => {
    await pg.close();
  });

  function admit() {
    return db.transaction(tx => admitDemo(tx as unknown as Parameters<typeof admitDemo>[0], "fixture-ip"));
  }

  async function startDemo() {
    const result = await admit();
    if (result.status !== 200) throw new Error("Demo fixture setup failed");
    viewer = result.demo;
    const [{ id }] = await db.select().from(entries).where(eq(entries.tmdbId, tmdbId));
    return id;
  }

  test("accepts a catalogue observation newer than the fixture and older than the demo", async () => {
    const cachedAt = new Date("2026-12-19T12:00:00Z");
    const id = await startDemo();
    await db.insert(titles).values({
      mediaType: "tv", tmdbId, state: "ok", name: "The Bear", sortName: "the bear",
      medium: "TV", isRomaji: false, refreshedAt: cachedAt, checkedAt: cachedAt,
    });
    const sample = find(tmdbId);
    // TMDB swapped S2E1 and S2E6 after the demo fixture was recorded.
    const lists = sample.seasonRatings.map(({ tmdbSeasonId, seasonNumber }) => ({
      id: tmdbSeasonId, seasonNumber, fetchedAt: cachedAt,
      episodes: sample.ticks.filter(tick => tick.seasonNumber === seasonNumber).map(tick => ({
        id: tick.tmdbEpisodeId, seasonNumber,
        episodeNumber: tick.tmdbEpisodeId === 4423396 ? 1 : tick.tmdbEpisodeId === 4423391 ? 6 : tick.episodeNumber,
        airDate: "2020-01-01", name: "Episode", stillUrl: null, overview: null,
      })).sort((a, b) => a.episodeNumber - b.episodeNumber),
    }));
    vi.mocked(getShowCatalog).mockResolvedValueOnce({
      fetchedAt: cachedAt, lists,
      seasons: lists.map(({ id, seasonNumber, episodes }) => ({
        id, seasonNumber, name: `Season ${seasonNumber}`, airDate: "2020-01-01", episodeCount: episodes.length,
      })),
    });
    const show = await getShow(id);
    expect(show?.ratingsGrid.source).toBe("catalogue");
    expect(show?.ratingsGrid.columns.flatMap(column => column.cells)).toContainEqual(
      expect.objectContaining({ tmdbEpisodeId: 4423396, episodeNumber: 1 }));
    const [tick] = await db.select().from(episodeTicks).where(eq(episodeTicks.tmdbEpisodeId, 4423396));
    const [entry] = await db.select().from(entries).where(eq(entries.id, id));
    expect.soft(tick).toMatchObject({ episodeNumber: 1, verifiedAt: cachedAt });
    expect.soft(entry).toMatchObject({ favouriteEpisodeNumber: 1, favouriteEpisodeObservedAt: cachedAt });
    expect.soft(show?.ratingsGrid.favouriteEpisode).toMatchObject({ tmdbEpisodeId: 4423396, episodeNumber: 1 });
  });

  test.each([
    ["within 150 days", "2027-05-15T17:36:28Z", 38],
    ["more than 150 days after the fixture", "2027-05-18T17:36:28Z", 0],
  ])("a demo started %s shows the eligible copies during an outage", async (_period, date, visible) => {
    vi.setSystemTime(new Date(date));
    const show = await getShow(await startDemo());
    expect(show?.ratingsGrid.source).toBe("copies");
    expect(show?.ratingsGrid.columns.flatMap(column => column.cells)).toHaveLength(visible);
  });

  test.each([undefined, null, "not-a-date", "2026-02-30T00:00:00Z"])(
    "rejects a missing or invalid fixture observation time (%s)", async (observedAt) => {
      const original = fixture.observedAt;
      try {
        if (observedAt === undefined) Reflect.deleteProperty(fixture, "observedAt");
        else Reflect.set(fixture, "observedAt", observedAt);
        await expect(admit()).rejects.toThrow(/fixture.*observedAt/i);
        expect(await db.$count(user)).toBe(0);
      } finally {
        Reflect.set(fixture, "observedAt", original);
      }
    },
  );
});
