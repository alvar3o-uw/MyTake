import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, expect, test } from "vitest";
import { entries, episodeTicks, seasonRatings, user } from "../lib/db/schema";
import type { DemoFixture } from "../tools/build-demo-fixture";

let library: DemoFixture["entries"];
const find = (tmdbId: number) => library.find(entry => entry.tmdbId === tmdbId)!;

beforeAll(() => {
  const fixture: DemoFixture = JSON.parse(readFileSync(new URL("../fixtures/demo-library.json", import.meta.url), "utf8"));
  expect(Object.keys(fixture)).toEqual(["entries"]);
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
