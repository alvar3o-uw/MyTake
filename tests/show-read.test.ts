import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as dal from "../lib/dal";
import { entries, episodeTicks, seasonRatings, titles, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: { id: viewer } }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const db = drizzle(pg);
const owner = randomUUID();
const other = randomUUID();
let viewer = owner;
const tmdbId = 603;
const past = "2001-01-01";
const future = "9999-12-31";
const fetchTmdb = vi.fn<typeof fetch>();
const day = 86_400_000;

function episode(id: number, season: number, number: number, date: string | null = past) {
  return { id, season_number: season, episode_number: number, air_date: date, name: `Episode ${id}` };
}

function season(number: number, episodes: ReturnType<typeof episode>[], date: string | null = past, id = 700 + number) {
  return { id, season_number: number, episode_count: episodes.length, episodes, air_date: date, name: `Season ${number}` };
}

function catalog(seasons: ReturnType<typeof season>[], failedSeason?: number) {
  fetchTmdb.mockImplementation(async (input) => {
    const url = new URL(String(input));
    const match = url.pathname.match(/^\/3\/tv\/603\/season\/(\d+)$/);
    if (match) {
      const number = Number(match[1]);
      const list = seasons.find(({ season_number }) => season_number === number);
      return list && number !== failedSeason ? Response.json(list) : new Response(null, { status: 503 });
    }
    if (url.pathname !== "/3/tv/603") throw new Error(`Unexpected mock URL ${url.pathname}`);
    const appended = url.searchParams.get("append_to_response")?.split(",") ?? [];
    return Response.json({
      id: tmdbId, original_name: "Signal", original_language: "ja", first_air_date: past,
      genres: [{ id: 16 }], origin_country: ["JP"], poster_path: "/signal.jpg",
      translations: { translations: [] }, alternative_titles: { results: [] },
      seasons: seasons.map((list) => ({ ...list, episodes: undefined })),
      ...Object.fromEntries(seasons.flatMap((list) => {
        const key = `season/${list.season_number}`;
        return appended.includes(key) && list.season_number !== failedSeason ? [[key, list]] : [];
      })),
    });
  });
}

async function entry(fields: Partial<typeof entries.$inferInsert> = {}) {
  const [row] = await db.insert(entries).values({
    userId: owner, mediaType: "tv", tmdbId, status: "watching", rating: 85, take: "Private take", ...fields,
  }).returning();
  return row.id;
}

const daysAgo = (days: number) => new Date(Date.now() - days * day);

function tick(entryId: string, tmdbEpisodeId: number, seasonNumber: number, episodeNumber: number,
  verifiedAt = daysAgo(2), userId = owner) {
  return db.insert(episodeTicks).values({ entryId, userId, tmdbEpisodeId, seasonNumber, episodeNumber, verifiedAt });
}

function rate(entryId: string, tmdbSeasonId: number, seasonNumber: number, verifiedAt = daysAgo(2)) {
  return db.insert(seasonRatings).values({ entryId, userId: owner, tmdbSeasonId, seasonNumber, rating: 75, verifiedAt });
}

function outage() {
  fetchTmdb.mockResolvedValue(new Response(null, { status: 503 }));
}

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchTmdb);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values([
    { id: owner, name: "Owner", email: "owner@example.test" },
    { id: other, name: "Other", email: "other@example.test" },
  ]);
});

beforeEach(async () => {
  viewer = owner;
  fetchTmdb.mockReset();
  outage();
  await db.delete(entries);
  await db.delete(titles);
  await db.insert(titles).values({
    mediaType: "tv", tmdbId, state: "ok", medium: "Anime", name: "Signal", sortName: "signal", isRomaji: false,
    posterPath: "/signal.jpg", year: 2001, refreshedAt: new Date(), checkedAt: new Date(), lastAiredSeason: 2, seasonCount: 2,
  });
});

afterEach(() => vi.useRealTimers());
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

test("AC1 owner-scoped show and season reads reject foreign, movie and unknown entries before TMDB", async () => {
  const foreign = await entry({ userId: other });
  const movie = await entry({ mediaType: "movie" });
  for (const denied of [foreign, movie, randomUUID(), "bad-id"]) {
    expect(await dal.getShow(denied)).toBeNull();
    expect(await dal.getShowSeason(denied, 1)).toBeNull();
  }
  expect(fetchTmdb).not.toHaveBeenCalled();
  viewer = other;
  catalog([season(1, [episode(11, 1, 1)])]);
  expect(await dal.getShow(foreign)).toMatchObject({ header: { id: foreign, title: { name: "Signal" } } });
});

test("AC1 header, current season, exact aired count and on-demand episodes with tick state", async () => {
  catalog([
    season(1, [episode(11, 1, 1), episode(12, 1, 2, null)]),
    season(2, [episode(21, 2, 1), episode(22, 2, 2, future)]),
    season(3, [episode(31, 3, 1, future)], future),
  ]);
  const id = await entry({ progressRevision: 6 });
  await tick(id, 11, 1, 1);
  await rate(id, 702, 2);
  expect(await dal.getShow(id)).toMatchObject({
    header: {
      id, status: "watching", rating: 85, take: "Private take", progressRevision: 6,
      title: { name: "Signal", year: 2001, medium: "Anime", posterUrl: "https://image.tmdb.org/t/p/w500/signal.jpg" },
    },
    seasons: [
      { seasonNumber: 1, id: 701, name: "Season 1", episodeCount: 2, airDate: past, aired: true, rating: null },
      { seasonNumber: 2, id: 702, name: "Season 2", episodeCount: 2, airDate: past, aired: true, rating: 75 },
      { seasonNumber: 3, id: 703, name: "Season 3", episodeCount: 1, airDate: future, aired: false, rating: null },
    ],
    specials: null,
    openSeason: { seasonNumber: 2, episodes: [
      { id: 21, seasonNumber: 2, episodeNumber: 1, name: "Episode 21", airDate: past, aired: true, ticked: false },
      { id: 22, episodeNumber: 2, airDate: future, aired: false, ticked: false },
    ] },
    progress: "S1E1", nextEpisode: { seasonNumber: 2, episodeNumber: 1, name: "Episode 21", id: 21 },
    airedCount: 2, tickedCount: 1, newSeason: false, unavailable: false,
  });
  expect(await dal.getShowSeason(id, 1)).toMatchObject({
    seasonNumber: 1, unavailable: false, episodes: [{ id: 11, ticked: true }, { id: 12, ticked: false }],
  });
});

test("R7/R7b/R8/R11 the hint follows status and regular ticks; specials are separate and never count", async () => {
  const lists = [
    season(0, [episode(1, 0, 1)]),
    season(1, [episode(11, 1, 1071)]),
    season(2, [episode(21, 2, 1)]),
  ];
  catalog(lists);
  const id = await entry({ status: "watched" });
  expect(await dal.getShow(id)).toMatchObject({
    progress: null, newSeason: false, airedCount: 2, tickedCount: 0,
    specials: { id: 700, seasonNumber: 0, rating: null },
  });
  await tick(id, 11, 1, 1071);
  expect(await dal.getShow(id)).toMatchObject({ newSeason: true, progress: "S1E1071", tickedCount: 1 });
  expect(await dal.getShowSeason(id, 0)).toMatchObject({
    unavailable: false, episodes: [{ id: 1, aired: true, ticked: false }],
  });
  await tick(id, 21, 2, 1);
  expect(await dal.getShow(id)).toMatchObject({
    newSeason: false, nextEpisode: null, openSeason: { seasonNumber: 2 }, airedCount: 2, tickedCount: 2,
  });
  await db.delete(episodeTicks).where(eq(episodeTicks.tmdbEpisodeId, 21));
  await db.update(entries).set({ status: "watching" }).where(eq(entries.id, id));
  expect(await dal.getShow(id)).toMatchObject({ newSeason: false });
  await db.update(titles).set({ seasonCount: 1, lastAiredSeason: 1 });
  catalog(lists.slice(0, 2));
  expect(await dal.getShow(id)).toMatchObject({ progress: "Ep 1071", newSeason: false, airedCount: 1, tickedCount: 1 });
});

test("AC10 old season first leaves moved ticks intact; only a complete read hides absent IDs", async () => {
  const id = await entry();
  await tick(id, 210, 2, 1);
  await tick(id, 211, 2, 2);
  await rate(id, 702, 2);
  const moved = [season(1, [episode(210, 1, 13)], past, 702), season(2, [episode(212, 2, 1)], past, 701)];
  catalog(moved);
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ episodes: [{ id: 212, ticked: false }] });
  catalog(moved, 2);
  expect(await dal.getShow(id)).toMatchObject({ unavailable: true, tickedCount: 2, progress: "S2E2" });
  catalog(moved);
  expect(await dal.getShow(id)).toMatchObject({
    seasons: [{ id: 702, seasonNumber: 1, rating: 75 }, { id: 701, seasonNumber: 2, rating: null }],
    progress: "S1E13", tickedCount: 1, nextEpisode: { id: 212 },
    ticks: [{ tmdbEpisodeId: 210, seasonNumber: 1, episodeNumber: 13 }],
  });
  expect(await dal.getShowSeason(id, 1)).toMatchObject({ episodes: [{ id: 210, ticked: true }] });
  outage();
  expect(await dal.getShow(id)).toMatchObject({ unavailable: true, tickedCount: 1, progress: "S1E13" });
  vi.setSystemTime(Date.now() + day);
  catalog([moved[0], season(2, [episode(211, 2, 3)], past, 701)]);
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ episodes: [{ id: 211, episodeNumber: 3, ticked: true }] });
  outage();
  expect(await dal.getShow(id)).toMatchObject({ tickedCount: 2, progress: "S2E3" });
});

test("AC10 older catalogue replies preserve newer verified copies and cannot hide newer ticks", async () => {
  const id = await entry();
  const newer = new Date();
  await tick(id, 210, 2, 1, newer);
  await tick(id, 211, 2, 2, newer);
  await rate(id, 702, 2, newer);
  vi.setSystemTime(daysAgo(1));
  catalog([season(1, [episode(210, 1, 13)], past, 702)]);
  expect(await dal.getShow(id)).toMatchObject({
    progress: "S2E2", tickedCount: 2, ticks: [
      { tmdbEpisodeId: 210, seasonNumber: 2, episodeNumber: 1 },
      { tmdbEpisodeId: 211, seasonNumber: 2, episodeNumber: 2 },
    ],
    seasons: [{ seasonNumber: 1, rating: null }],
  });
  vi.setSystemTime(newer);
  catalog([season(2, [episode(210, 2, 1), episode(211, 2, 2)])]);
  expect(await dal.getShow(id)).toMatchObject({ seasons: [{ seasonNumber: 2, rating: 75 }] });
});

test("AC12/AC15 outage shows fresh copied numbers and hides expired or purged copies until TMDB confirms", async () => {
  const id = await entry();
  const old = daysAgo(151);
  await tick(id, 11, 1, 1);
  await tick(id, 21, 2, 1, old);
  await db.insert(episodeTicks).values({ entryId: id, userId: owner, tmdbEpisodeId: 22 });
  await rate(id, 702, 2, old);
  expect(await dal.getShow(id)).toMatchObject({
    header: { id, title: { name: "Signal" } }, unavailable: true,
    openSeason: null, nextEpisode: null, airedCount: null, progress: "S1E1", tickedCount: 1,
    ticks: [{ tmdbEpisodeId: 11, seasonNumber: 1, episodeNumber: 1 }],
  });
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ seasonNumber: 2, unavailable: true, episodes: [] });
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1), episode(22, 2, 2)])]);
  expect(await dal.getShow(id)).toMatchObject({
    unavailable: false, progress: "S2E2", tickedCount: 3, airedCount: 3,
    seasons: [{ rating: null }, { rating: 75 }],
  });
  outage();
  expect(await dal.getShow(id)).toMatchObject({ unavailable: true, progress: "S2E2", tickedCount: 3 });
});

test("AC15 title sweep renews old copies for both owners using at most two TMDB calls", async () => {
  const id = await entry();
  const foreign = await entry({ userId: other });
  const old = daysAgo(31);
  await tick(id, 210, 2, 1, old);
  await tick(foreign, 210, 2, 1, old, other);
  await rate(id, 702, 2, old);
  await db.update(titles).set({ refreshedAt: daysAgo(8), checkedAt: daysAgo(8) });
  catalog([season(1, [episode(210, 1, 13)], past, 702)]);
  expect(await dal.sweepTitles()).toMatchObject({ refreshed: 1, failed: 0 });
  expect(fetchTmdb).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() - day);
  expect(await dal.getShow(id)).toMatchObject({ progress: "Ep 13", seasons: [{ rating: 75 }] });
  outage();
  viewer = other;
  expect(await dal.getShow(foreign)).toMatchObject({ progress: "Ep 13", unavailable: true });
});

test("AC12/AC15 a usable cached list survives an outage without renewing the copy's age", async () => {
  const id = await entry();
  const now = Date.now();
  await tick(id, 11, 1, 1, daysAgo(151));
  catalog([season(1, [episode(11, 1, 1)])]);
  const tmdb = await import("../lib/tmdb");
  const cached = await tmdb.getShowCatalog(tmdbId);
  const read = vi.spyOn(tmdb, "getShowCatalog").mockResolvedValue(cached);
  try {
    outage();
    expect(await dal.getShow(id)).toMatchObject({ unavailable: false, progress: "Ep 1", tickedCount: 1 });
    vi.setSystemTime(now + 20 * day);
    expect(await dal.getShow(id)).toMatchObject({ unavailable: false, progress: "Ep 1", tickedCount: 1 });
  } finally {
    read.mockRestore();
  }
  vi.setSystemTime(now + 151 * day);
  expect(await dal.getShow(id)).toMatchObject({ unavailable: true, progress: null, ticks: [], tickedCount: 0 });
});
