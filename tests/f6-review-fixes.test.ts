import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { getCache } from "@vercel/functions";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import * as dal from "../lib/dal";
import { entries, episodeTicks, titles } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const origin = "http://127.0.0.1:3000";
const pg = new PGlite();
const db = drizzle(pg);
let requestHeaders: Headers;
const fetchTmdb = vi.fn<typeof fetch>();
const tmdbId = 101;
const first = { seasonNumber: 1, tmdbEpisodeId: 1100 };
const past = "2000-01-01";

function season(seasonNumber: number, names = ["Episode 1"]) {
  return {
    id: 500 + seasonNumber,
    season_number: seasonNumber,
    episodes: names.map((name, index) => ({
      id: 1000 + seasonNumber * 100 + index,
      season_number: seasonNumber,
      episode_number: index + 1,
      name,
      air_date: past,
    })),
  };
}

function tmdbReply(input: Parameters<typeof fetch>[0], lists = [season(1), season(2)]) {
  const url = new URL(String(input));
  if (url.pathname.startsWith(`/3/tv/${tmdbId}/season/`)) {
    const list = lists.find(({ season_number }) => String(season_number) === url.pathname.split("/").at(-1));
    return list ? Response.json(list) : new Response(null, { status: 404 });
  }
  if (url.pathname !== `/3/tv/${tmdbId}`) return new Response(null, { status: 404 });
  const append = url.searchParams.get("append_to_response")?.split(",") ?? [];
  return Response.json({
    id: tmdbId, original_name: "Paper Maze", original_language: "ja", first_air_date: past, status: "Ended",
    genres: [], origin_country: ["JP"], translations: { translations: [] }, alternative_titles: { results: [] },
    seasons: lists.map(({ id, season_number, episodes }) => ({
      id, season_number, episode_count: episodes.length, air_date: past,
    })),
    ...Object.fromEntries(lists.filter(({ season_number }) => append.includes(`season/${season_number}`))
      .map((list) => [`season/${list.season_number}`, list])),
  });
}

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", fetchTmdb);
  await migrate(db, { migrationsFolder: "drizzle" });
  const account = await createSignedInAccount(POST, origin, db);
  requestHeaders = new Headers({ cookie: account.cookie });
});

beforeEach(async () => {
  await db.delete(entries);
  await db.delete(titles);
  await getCache().delete(`mytake-show-seasons:${tmdbId}`);
  fetchTmdb.mockReset().mockImplementation(async (input) => tmdbReply(input));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

async function addShow(status: dal.Entry["status"] = "watching") {
  const result = await dal.addEntry({ mediaType: "tv", tmdbId, status });
  if (!result.ok) throw new Error(`Add failed: ${result.error}`);
  return result.entry.id;
}

test("rating an existing purged tick restores its copy for an outage and preserves the tick", async () => {
  const id = await addShow();
  const target = { id, ...first };
  expect(await dal.tickEpisode(target)).toMatchObject({ ok: true });
  const [original] = await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id));
  await pg.exec(await readFile(new URL("../scripts/purge-tmdb.sql", import.meta.url), "utf8"));
  await getCache().delete(`mytake-show-seasons:${tmdbId}`);

  expect(await dal.rateEpisode({ ...target, rating: "8.5" })).toMatchObject({ ok: true });
  expect.soft(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id))).toMatchObject([{
    id: original.id, tickedAt: original.tickedAt, tmdbEpisodeId: first.tmdbEpisodeId,
    seasonNumber: 1, episodeNumber: 1, rating: 85, verifiedAt: expect.any(Date),
  }]);

  fetchTmdb.mockResolvedValue(new Response(null, { status: 503 }));
  expect((await dal.getShow(id))?.ratingsGrid).toMatchObject({
    source: "copies", columns: [{ seasonNumber: 1, cells: [{ tmdbEpisodeId: first.tmdbEpisodeId, rating: 85 }] }],
  });
});

test("the title sweep follows a due favourite that moved beyond the bounded season batch", async () => {
  const lists = Array.from({ length: 41 }, (_, index) => season(index + 1));
  fetchTmdb.mockImplementation(async (input) => tmdbReply(input, lists));
  const id = await addShow();
  expect(await dal.setFavouriteEpisode({ id, ...first })).toMatchObject({ ok: true });
  const aged = new Date(Date.now() - 31 * 86_400_000);
  await db.update(entries).set({ favouriteEpisodeVerifiedAt: aged, favouriteEpisodeObservedAt: aged }).where(eq(entries.id, id));
  await db.update(titles).set({ refreshedAt: aged, checkedAt: aged, airingStatus: "Ended", progressWasAiring: false });
  lists[0].episodes[0].id = 9100;
  Object.assign(lists[24].episodes[0], { id: first.tmdbEpisodeId, name: "Moved to Season 25" });

  expect(await dal.sweepTitles()).toMatchObject({ refreshed: 1, failed: 0 });
  const [entry] = await db.select().from(entries).where(eq(entries.id, id));
  expect(entry).toMatchObject({
    favouriteEpisodeTmdbId: first.tmdbEpisodeId, favouriteEpisodeSeason: 25, favouriteEpisodeNumber: 1,
    favouriteEpisodeName: "Moved to Season 25", favouriteEpisodeVerifiedAt: expect.any(Date),
  });
  expect(entry.favouriteEpisodeVerifiedAt!.getTime()).toBeGreaterThan(aged.getTime());
  expect(await dal.sweepProgress()).toMatchObject({ checked: 0 });
});

test("a show stays readable with NUL and lone surrogates in TMDB episode names", async () => {
  const invalid = String.fromCharCode(0, 0xd800, 0);
  const lists = [season(1, [`Paper${invalid} Maze 🍿\uDC00`, invalid]), season(2)];
  fetchTmdb.mockImplementation(async (input) => tmdbReply(input, lists));
  const id = await addShow();
  expect(await dal.getShow(id)).toMatchObject({
    unavailable: false,
    openSeason: { episodes: [{ name: "Paper Maze 🍿" }, { name: "" }] },
  });

  expect(await dal.setFavouriteEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 1101 })).toMatchObject({ ok: true });
  expect((await dal.getShow(id))?.ratingsGrid).toMatchObject({
    favouriteEpisode: { tmdbEpisodeId: 1101, name: null },
  });
});

test.each(["8.5", null])("an episode rating write (%s) on Watchlist rejects without TMDB", async (rating) => {
  const id = await addShow("watchlist");
  fetchTmdb.mockClear().mockResolvedValue(new Response(null, { status: 503 }));

  expect.soft(await dal.rateEpisode({ id, ...first, rating })).toEqual({ ok: false, error: "invalid-input" });
  expect(fetchTmdb).not.toHaveBeenCalled();
});
