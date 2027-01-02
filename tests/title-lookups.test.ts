import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET } from "../app/api/search/route";
import * as dal from "../lib/dal";
import { entries, user } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: viewer }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("@vercel/functions", () => ({ getCache: () => ({
  get: async (key: string) => saved.get(key) ?? null,
  set: async (key: string, value: unknown) => { saved.set(key, value); },
}) }));

const pg = new PGlite();
const db = drizzle(pg);
const saved = new Map<string, unknown>();
const viewer = { id: "viewer", demoExpiresAt: null as Date | null };
const show = { mediaType: "tv", tmdbId: 71, status: "watchlist" } as const;
const movie = (tmdbId: number) => ({ mediaType: "movie", tmdbId, status: "watchlist" });
const limited = { ok: false, status: 429, message: "Too many title lookups, try again later" };
const requests: string[] = [];
const film = { media_type: "movie", id: 2, original_title: "Film", original_language: "en", title: "Film", genre_ids: [] };
const hit = { ...film, id: 3, original_language: "fr" };

const dates = { title: "", season: "", episode: null as string | null };

async function tmdb(input: RequestInfo | URL) {
  const url = new URL(String(input));
  requests.push(url.pathname);
  if (url.pathname.includes("/search/")) {
    const query = url.searchParams.get("query");
    return Response.json({ results: query === "missing" ? [] : query === "foreign" ? [hit] : [film, hit] });
  }
  const id = Number(url.pathname.split("/")[3]);
  if (id > 100) return new Response(null, { status: 404 });
  const season = {
    id: 555, season_number: 1,
    episodes: [{ id: 777, season_number: 1, episode_number: 1, air_date: dates.episode, name: "Pilot" }],
  };
  if (url.pathname.endsWith("/season/1")) return Response.json(season);
  return Response.json({
    id, original_title: "Film", original_name: "Show", original_language: "en", genres: [], origin_country: [],
    translations: { translations: [] }, alternative_titles: { titles: [], results: [] },
    status: "Ended", first_air_date: dates.title, seasons: [{ id: 555, season_number: 1, episode_count: 1, air_date: dates.season }],
    ...(url.searchParams.get("append_to_response") === "season/1" && { "season/1": season }),
  });
}

beforeAll(async () => {
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "fixture");
  vi.stubEnv("DEMO_ENABLED", "true");
  vi.stubGlobal("fetch", tmdb);
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  viewer.demoExpiresAt = new Date(Date.now() + 3600000);
  dates.title = dates.season = dates.episode = "2001-01-01";
  saved.clear();
  requests.length = 0;
  await pg.exec('TRUNCATE "user", demo_search, titles CASCADE');
  await db.insert(user).values({ ...viewer, name: "Viewer", email: "viewer@example.test", createdAt: new Date(), updatedAt: new Date() });
});

afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

async function budget(left: number) {
  await pg.query("INSERT INTO demo_search (id, operation, searched_at) SELECT i::text, 'lookup', $1 FROM generate_series(1, $2::int) i",
    [new Date(), 120 - left]);
}

async function libraryShow() {
  const [row] = await db.insert(entries).values({ ...show, userId: viewer.id }).returning();
  return row.id;
}

test("a watched add stops before the episode request when the title spent the last lookup", async () => {
  await budget(1);
  expect(await dal.addEntry({ ...show, status: "watched" })).toEqual({ ...limited, error: "rate-limited", retryAfter: 3600 });
  expect(requests).toEqual(["/3/tv/71"]);
  expect(await db.$count(entries)).toBe(0);
});

test("search charges a detail once and reuses it across searches", async () => {
  await budget(1);
  expect(await dal.searchEntries("film")).toHaveLength(2);
  expect(await dal.searchEntries("film")).toHaveLength(2);
  await expect(dal.searchEntries("film")).resolves.toMatchObject([{ id: 2 }, { id: 3 }]);
  expect(requests).toHaveLength(4);
  expect(await dal.addEntry(movie(4))).toMatchObject(limited);
});

test("a demo can still search when only the first request is affordable", async () => {
  await budget(0);
  expect(await dal.searchEntries("film")).toMatchObject([{ id: 2 }]);
  expect(requests).toEqual(["/3/search/multi"]);
});

test("warming spends two lookups and saved show and season details open at zero", async () => {
  await budget(3);
  const result = await dal.addEntry(show);
  if (!result.ok) throw new Error(result.error);
  const { id } = result.entry;
  saved.clear();
  await dal.warmShow(id);
  expect(await dal.getShow(id)).toMatchObject({ unavailable: false, openSeason: { episodes: [{ name: "Pilot" }] } });
  expect(await dal.getShowSeason(id, 1)).toMatchObject({ unavailable: false });
  expect(requests).toHaveLength(3);
  expect(await dal.addEntry(movie(4))).toMatchObject(limited);
});

test.each(["show", "season", "warm", "entry", "library", "names"])("cold %s reads stop at zero", async (read) => {
  await budget(0);
  const id = await libraryShow();
  switch (read) {
    case "show": expect(await dal.getShow(id)).toMatchObject({ unavailable: true }); break;
    case "season": expect(await dal.getShowSeason(id, 1)).toMatchObject({ unavailable: true }); break;
    case "warm": await dal.warmShow(id); break;
    case "entry": await dal.getEntry(id); break;
    case "library": {
      const jobs: (() => Promise<void>)[] = [];
      await dal.listLibrary(parseLibraryQuery({}), job => jobs.push(job));
      for (const job of jobs) await job();
      break;
    }
    case "names": await dal.getEpisodeNames([{ tmdbId: 71, seasonNumber: 1, episodeNumber: 1, tmdbEpisodeId: 777 }]);
  }
  expect(requests).toHaveLength(0);
});

test("regular reads work at zero demo lookups and failed adds count for one minute", async () => {
  viewer.demoExpiresAt = null;
  await budget(0);
  const id = await libraryShow();
  expect(await dal.getShow(id)).toMatchObject({ unavailable: false });
  expect(await dal.searchEntries("film")).toHaveLength(2);
  requests.length = 0;
  for (let i = 0; i < 30; i++) {
    expect(await dal.addEntry(movie(101 + i))).toMatchObject({ error: "title-not-found" });
  }
  expect(await dal.addEntry(show)).toMatchObject({ ok: true });
  expect(await dal.addEntry(movie(4))).toMatchObject({ ...limited, retryAfter: 60 });
  expect(requests).toHaveLength(30);
  vi.setSystemTime(Date.now() + 60_000);
  expect(await dal.addEntry(movie(4))).toMatchObject({ ok: true });
});

test.each(["account", "demo"])("a failed %s counter refuses the add before TMDB", async (kind) => {
  const table = kind === "account" ? "search_rate_limit" : "demo_search";
  if (kind === "account") viewer.demoExpiresAt = null;
  await pg.exec(`ALTER TABLE ${table} ADD CONSTRAINT refuse_insert CHECK (false)`);
  try {
    expect(await dal.addEntry(movie(4))).toMatchObject(limited);
    expect(requests).toHaveLength(0);
  } finally {
    await pg.exec(`ALTER TABLE ${table} DROP CONSTRAINT refuse_insert`);
  }
});

test.each(["show", "season"])("a cold %s spends the last lookup on membership before episodes", async (read) => {
  await budget(2);
  const added = await dal.addEntry(show);
  if (!added.ok) throw new Error(added.error);
  saved.clear();
  const result = read === "show" ? await dal.getShow(added.entry.id) : await dal.getShowSeason(added.entry.id, 1);
  expect(requests).toHaveLength(2);
  expect(result).toMatchObject({ unavailable: true });
  expect(await dal.addEntry(movie(4))).toMatchObject(limited);
});

test("an entry can fetch its missing title as soon as lookups return", async () => {
  await budget(0);
  const id = await libraryShow();
  await dal.getEntry(id);
  expect(requests).toEqual([]);
  await pg.exec("DELETE FROM demo_search");
  await dal.getEntry(id);
  expect(requests).toEqual(["/3/tv/71"]);
});

test("a failed title request leaves a pending title", async () => {
  const id = await libraryShow();
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 503 }));
  await dal.getEntry(id);
  vi.restoreAllMocks();
  expect((await pg.query("SELECT state FROM titles")).rows).toEqual([{ state: "pending" }]);
});

test("a library refresh returns refused claims", async () => {
  await budget(0);
  const checked = new Date(Date.now() - 86400000);
  await libraryShow();
  await pg.query("INSERT INTO titles (media_type, tmdb_id, state, checked_at) VALUES ('tv', 71, 'pending', $1)", [checked]);
  const jobs: (() => Promise<void>)[] = [];
  await dal.listLibrary(parseLibraryQuery({}), job => jobs.push(job));
  for (const job of jobs) await job();
  expect(requests).toEqual([]);
  expect((await pg.query("SELECT checked_at = $1 AS restored FROM titles", [checked])).rows).toEqual([{ restored: true }]);
});

test.each([0, 1, 2])("a newer title can update an undated episode with %i lookups left", async left => {
  dates.episode = null;
  const id = await libraryShow();
  expect((await dal.getShow(id))?.airedCount).toBe(0);
  const initial = requests.length;
  expect((await dal.getShow(id))?.airedCount).toBe(0);
  expect(requests).toHaveLength(initial);

  vi.setSystemTime(Date.now() + 1000);
  await pg.query("UPDATE titles SET checked_at = $1, refreshed_at = $1", [new Date().toISOString()]);
  dates.episode = "2001-01-01";
  await pg.exec("DELETE FROM demo_search");
  await budget(left);
  expect((await dal.getShow(id))?.airedCount).toBe(left === 2 ? 1 : 0);
  expect(requests).toHaveLength(initial + left);
  expect(await dal.addEntry(movie(4))).toMatchObject(limited);
});

test("search returns the lookup retry time when every hit needs refused details", async () => {
  await budget(0);
  vi.setSystemTime(Date.now() + 60000);
  expect(await dal.searchEntries("missing")).toEqual([]);
  const response = await GET(new Request("https://example.test/api/search?q=foreign"));
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("3540");
  expect(requests).toEqual(["/3/search/multi", "/3/search/multi"]);
});

test.each(["title", "season", "episode"] as const)("an unannounced %s date keeps the show available", async field => {
  dates[field] = "not a date";
  const added = await dal.addEntry(show);
  if (!added.ok) throw new Error(added.error);
  const id = added.entry.id;
  expect((await dal.getEntry(id))?.title?.year).toBe(field === "title" ? null : 2001);
  expect(await dal.getShow(id)).toMatchObject({
    unavailable: false,
    seasons: [{ airDate: field === "season" ? null : "2001-01-01" }],
  });
  expect(await dal.getShowSeason(id, 1)).toMatchObject({
    episodes: [{ name: "Pilot", airDate: field === "episode" ? null : "2001-01-01" }],
  });
});
