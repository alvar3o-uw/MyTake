import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { getCache } from "@vercel/functions";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as dal from "../lib/dal";
import { entries, episodeTicks, seasonRatings, titles, user } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: { id: viewer } }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const logQuery = vi.fn<(query: string) => void>();
const db = drizzle(pg, { logger: { logQuery } });
const owner = randomUUID();
const other = randomUUID();
let viewer = owner;
const tmdbId = 603;
const past = "2001-01-01";
const future = "9999-12-31";
const fetchTmdb = vi.fn<typeof fetch>();
const day = 86_400_000;
const summaryKey = `mytake-show-seasons:${tmdbId}`;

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
      ...Object.fromEntries(seasons.flatMap(({ season_number, episodes, air_date, name }) => {
        const key = `season/${season_number}`;
        return appended.includes(key) && season_number !== failedSeason
          ? [[key, { season_number, episodes, air_date, name }]] : [];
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

function title(fields: Partial<typeof titles.$inferInsert> = {}): typeof titles.$inferInsert {
  return {
    mediaType: "tv", tmdbId, state: "ok", medium: "Anime", name: "Signal", sortName: "signal", isRomaji: false,
    posterPath: "/signal.jpg", year: 2001, refreshedAt: new Date(), checkedAt: new Date(), lastAiredSeason: 2, seasonCount: 2,
    ...fields,
  };
}

function library() {
  return dal.listLibrary(parseLibraryQuery({}), () => {});
}

async function libraryCard(id: string) {
  return (await library()).items.find((item) => item.id === id);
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
  await getCache().delete(summaryKey);
  await db.delete(entries);
  await db.delete(titles);
  await db.insert(titles).values(title());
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

test("getShow opens episodes from an id-less appended season with its summary ID", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1)], past, 702)]);

  expect(await dal.getShow(id)).toMatchObject({
    unavailable: false,
    seasons: [{ id: 702, seasonNumber: 1 }],
    openSeason: { seasonNumber: 1, episodes: [{ id: 11, name: "Episode 11", aired: true }], unavailable: false },
  });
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
  expect.soft(await dal.getShow(id)).toMatchObject({
    header: {
      id, status: "watching", rating: 85, take: "Private take", progressRevision: 6,
      title: { name: "Signal", year: 2001, medium: "Anime", posterUrl: "https://image.tmdb.org/t/p/w500/signal.jpg" },
    },
    seasons: [
      { seasonNumber: 1, id: 701, name: "Season 1", episodeCount: 2, airedCount: 1, airDate: past, aired: true, rating: null },
      { seasonNumber: 2, id: 702, name: "Season 2", episodeCount: 2, airedCount: 1, airDate: past, aired: true, rating: 75 },
      { seasonNumber: 3, id: 703, name: "Season 3", episodeCount: 1, airedCount: 0, airDate: future, aired: false, rating: null },
    ],
    specials: null,
    openSeason: { seasonNumber: 2, episodes: [
      { id: 21, seasonNumber: 2, episodeNumber: 1, name: "Episode 21", airDate: past, aired: true, ticked: false },
      { id: 22, episodeNumber: 2, airDate: future, aired: false, ticked: false },
    ] },
    progress: "S1E1", nextEpisode: { seasonNumber: 2, episodeNumber: 1, name: "Episode 21", id: 21 },
    airedCount: 2, tickedCount: 1, progressLabel: null, unavailable: false,
  });
  expect(fetchTmdb).toHaveBeenCalledTimes(2);
  expect(await dal.getShowSeason(id, 1)).toMatchObject({
    seasonNumber: 1, unavailable: false, episodes: [{ id: 11, ticked: true }, { id: 12, ticked: false }],
  });
});

test("R7b/R8/R11 specials are separate and never count toward aired progress", async () => {
  const lists = [
    season(0, [episode(1, 0, 1)]),
    season(1, [episode(11, 1, 1071)]),
    season(2, [episode(21, 2, 1)]),
  ];
  catalog(lists);
  const id = await entry({ status: "watched" });
  const show = await dal.getShow(id);
  expect(show).toMatchObject({
    progress: null, progressLabel: null, airedCount: 2, tickedCount: 0,
    specials: { id: 700, seasonNumber: 0, rating: null },
  });
  expect(show?.specials).not.toHaveProperty("airedCount");
  await tick(id, 11, 1, 1071);
  expect(await dal.getShow(id)).toMatchObject({ progressLabel: null, progress: "S1E1071", tickedCount: 1 });
  expect(await dal.getShowSeason(id, 0)).toMatchObject({
    unavailable: false, episodes: [{ id: 1, aired: true, ticked: false }],
  });
  await tick(id, 21, 2, 1);
  expect(await dal.getShow(id)).toMatchObject({
    progressLabel: null, nextEpisode: null, openSeason: { seasonNumber: 2 }, airedCount: 2, tickedCount: 2,
  });
  await db.delete(episodeTicks).where(eq(episodeTicks.tmdbEpisodeId, 21));
  await db.update(entries).set({ status: "watching" }).where(eq(entries.id, id));
  expect(await dal.getShow(id)).toMatchObject({ progressLabel: null });
  await db.update(titles).set({ seasonCount: 1, lastAiredSeason: 1 });
  catalog(lists.slice(0, 2));
  expect(await dal.getShow(id)).toMatchObject({ progress: "Ep 1071", progressLabel: null, airedCount: 1, tickedCount: 1 });
});

test("AC10 old season first leaves moved ticks intact; only a complete read hides absent IDs", async () => {
  const id = await entry();
  await tick(id, 210, 2, 1);
  await tick(id, 211, 2, 2);
  await rate(id, 702, 2);
  const moved = [season(1, [episode(210, 1, 13)], past, 702), season(2, [episode(212, 2, 1)], past, 701)];
  catalog(moved);
  await getCache().set(summaryKey, [{ seasonNumber: 2 }]);
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ episodes: [{ id: 212, ticked: false }] });
  catalog(moved, 2);
  expect(await dal.getShow(id)).toMatchObject({ unavailable: false, tickedCount: 2, progress: "S2E2" });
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
  await getCache().set(summaryKey, [{ seasonNumber: 2 }]);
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

test("title sweep corrects stored episode and rating copies from id-less appended seasons", async () => {
  const id = await entry();
  const old = daysAgo(31);
  await tick(id, 210, 2, 1, old);
  await rate(id, 702, 2, old);
  await db.update(titles).set({ refreshedAt: daysAgo(8), checkedAt: daysAgo(8) });
  catalog([season(1, [episode(210, 1, 13)], past, 702)]);

  await dal.sweepTitles();
  expect.soft(await db.select().from(episodeTicks)).toMatchObject([
    { entryId: id, tmdbEpisodeId: 210, seasonNumber: 1, episodeNumber: 13 },
  ]);
  expect.soft(await db.select().from(seasonRatings)).toMatchObject([
    { entryId: id, tmdbSeasonId: 702, seasonNumber: 1, rating: 75 },
  ]);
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

test("R8 library progress uses airing order and appears only on Watching shows with ticks", async () => {
  const watching = await entry();
  const singleSeason = await entry({ tmdbId: tmdbId + 1 });
  const watchlist = await entry({ tmdbId: tmdbId + 2, status: "watchlist", rating: null, take: null });
  const noTicks = await entry({ tmdbId: tmdbId + 3 });
  await db.insert(titles).values([
    title({ tmdbId: tmdbId + 1, seasonCount: 1, lastAiredSeason: 1 }),
    title({ tmdbId: tmdbId + 2 }), title({ tmdbId: tmdbId + 3 }),
  ]);
  await tick(watching, 20, 2, 5, daysAgo(3));
  await tick(watching, 21, 2, 4);
  await tick(watching, 30, 1, 12);
  await tick(singleSeason, 31, 1, 1071);
  await tick(watchlist, 32, 1, 1);

  expect((await library()).items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: watching, progress: "S2E5", progressLabel: null }),
    expect.objectContaining({ id: singleSeason, progress: "Ep 1071", progressLabel: null }),
    expect.objectContaining({ id: watchlist, progress: null, progressLabel: null }),
    expect.objectContaining({ id: noTicks, progress: null, progressLabel: null }),
  ]));
});

test("AC11 a 24-card library page fetches only for an uncached title", async () => {
  const watching = await entry();
  await tick(watching, 11, 1, 1);
  const extraTitles = Array.from({ length: 23 }, (_, index) => title({ tmdbId: tmdbId + 1 + index }));
  await db.insert(titles).values(extraTitles);
  const [watched, secondWatching] = await db.insert(entries).values(extraTitles.map(({ tmdbId }, index) => ({
    userId: owner, mediaType: "tv" as const, tmdbId, status: index === 0 ? "watched" as const : "watching" as const,
  }))).returning();
  await tick(watched.id, 11, 1, 1);
  await tick(secondWatching.id, 21, 2, 1);

  const warm = await library();
  expect(warm.items).toHaveLength(24);
  expect(fetchTmdb).not.toHaveBeenCalled();

  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)])]);
  await db.delete(titles).where(eq(titles.tmdbId, tmdbId));
  const cold = await library();
  expect(cold.items).toHaveLength(24);
  expect(fetchTmdb).toHaveBeenCalledOnce();
  expect(new URL(String(fetchTmdb.mock.calls[0][0])).pathname).toBe(`/3/tv/${tmdbId}`);

  for (const { items } of [warm, cold]) {
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: watching, progress: "S1E1", progressLabel: null }),
      expect.objectContaining({ id: watched.id, progress: null, progressLabel: null }),
      expect.objectContaining({ id: secondWatching.id, progress: "S2E1", progressLabel: null }),
    ]));
  }
});

test("AC15 expired, missing and purged episode copies leave both card fields empty", async () => {
  const invalidCopies = [
    { verifiedAt: daysAgo(151) },
    { missingAt: new Date() },
    { verifiedAt: null, seasonNumber: null, episodeNumber: null },
  ];
  await db.insert(titles).values(invalidCopies.map((_, index) => title({ tmdbId: tmdbId + 1 + index })));
  const cardIds = [];
  for (const [index, copy] of invalidCopies.entries()) {
    const id = await entry({ tmdbId: tmdbId + 1 + index, status: index === 2 ? "watched" : "watching" });
    await db.insert(episodeTicks).values({
      entryId: id, userId: owner, tmdbEpisodeId: 11, seasonNumber: 1, episodeNumber: 1, verifiedAt: daysAgo(2), ...copy,
    });
    cardIds.push(id);
  }

  const { items } = await library();
  expect(items).toEqual(expect.arrayContaining(cardIds.map((id) =>
    expect.objectContaining({ id, progress: null, progressLabel: null }))));
});

test("AC15 expired or unavailable title summaries leave regular tick progress in season-episode form", async () => {
  const watching = await entry();
  const watched = await entry({ tmdbId: tmdbId + 1, status: "watched" });
  const noTitle = await entry({ tmdbId: tmdbId + 2 });
  await db.update(titles).set({ refreshedAt: daysAgo(151), seasonCount: 1 });
  await db.insert(titles).values(title({ tmdbId: tmdbId + 1, refreshedAt: daysAgo(151) }));
  await tick(watching, 11, 1, 1071);
  await tick(watched, 11, 1, 1071);
  await tick(noTitle, 11, 1, 1071);

  expect((await library()).items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: watching, title: null, progress: "S1E1071", progressLabel: null }),
    expect.objectContaining({ id: watched, title: null, progress: null, progressLabel: null }),
    expect.objectContaining({ id: noTitle, title: null, progress: "S1E1071", progressLabel: null }),
  ]));
});

test("C2 an incomplete season HTTP 200 cannot hide a tick or save Watched", async () => {
  const id = await entry();
  await tick(id, 12, 1, 2);
  catalog([{ ...season(1, [episode(11, 1, 1)]), episode_count: 2 }]);
  expect.soft(await dal.getShow(id)).toMatchObject({ tickedCount: 1, airedCount: null });
  expect.soft(await dal.updateEntry({ id, status: "watched" })).toEqual({ ok: false, error: "title-unavailable" });
  expect.soft(await db.select().from(episodeTicks)).toMatchObject([{ tmdbEpisodeId: 12, missingAt: null }]);
  expect.soft(await libraryCard(id)).toMatchObject({ status: "watching" });
});

test("C3 a readable season opens despite a failed peer, and expansion reuses the catalog", async () => {
  const id = await entry();
  await tick(id, 22, 2, 2);
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)])], 2);
  expect.soft(await dal.getShow(id)).toMatchObject({
    unavailable: false, airedCount: null, tickedCount: 1,
    seasons: [{ seasonNumber: 1, airedCount: 1 }, { seasonNumber: 2, airedCount: null, aired: false }],
    openSeason: { seasonNumber: 1, episodes: [{ id: 11 }] },
  });
  const tmdb = await import("../lib/tmdb");
  const snapshot = await tmdb.getShowCatalog(tmdbId).catch(() => null);
  const cached = vi.spyOn(tmdb, "getShowCatalog");
  if (snapshot) cached.mockResolvedValue(snapshot);
  try {
    fetchTmdb.mockClear();
    expect.soft(await dal.getShowSeason(id, 1)).toMatchObject({ episodes: [{ id: 11 }] });
    expect.soft(await dal.getShowSeason(id, 2)).toMatchObject({ seasonNumber: 2, unavailable: true });
    expect.soft(fetchTmdb).not.toHaveBeenCalled();
    expect.soft(await db.select().from(episodeTicks)).toMatchObject([{ tmdbEpisodeId: 22, missingAt: null }]);
  } finally {
    cached.mockRestore();
  }
});

test("C5 a tick whose air date moved into the future stays saved and is excluded from both views", async () => {
  const id = await entry();
  await tick(id, 11, 1, 1);
  await tick(id, 12, 1, 2);
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2, future)])]);
  expect.soft(await dal.getShow(id)).toMatchObject({
    airedCount: 1, tickedCount: 1, progress: "Ep 1", ticks: [{ tmdbEpisodeId: 11 }],
    openSeason: { episodes: [{ id: 11, ticked: true }, { id: 12, aired: false, ticked: true }] },
  });
  expect.soft(await libraryCard(id)).toMatchObject({ progress: "S1E1" });
  expect.soft(await db.select().from(episodeTicks)).toHaveLength(2);
  vi.setSystemTime(Date.now() + day);
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2)])]);
  expect(await dal.getShow(id)).toMatchObject({ airedCount: 2, tickedCount: 2, progress: "Ep 2" });
});

test("C6 the season action returns ticks and the same locked entry revision", async () => {
  const id = await entry({ progressRevision: 7 });
  catalog([season(1, [episode(11, 1, 1)])]);
  await tick(id, 11, 1, 1);
  await dal.getShow(id);
  const { loadShowSeasonAction } = await import("../app/actions/entries");
  expect(await loadShowSeasonAction(id, 1)).toMatchObject({ progressRevision: 7, episodes: [{ ticked: true }] });
  await db.delete(episodeTicks).where(eq(episodeTicks.entryId, id));
  await db.update(entries).set({ progressRevision: 8 }).where(eq(entries.id, id));
  expect(await loadShowSeasonAction(id, 1)).toMatchObject({ progressRevision: 8, episodes: [{ ticked: false }] });
});

test("C8 aired episodes enable tools for a season with no premiere date without creating a New season hint", async () => {
  const id = await entry({ status: "watched" });
  await tick(id, 11, 1, 1);
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)], null)]);
  expect(await dal.getShow(id)).toMatchObject({
    seasons: [{ seasonNumber: 1, aired: true }, { seasonNumber: 2, airDate: null, aired: true }],
    openSeason: { seasonNumber: 2 }, progressLabel: null,
  });
});

test.each(["pending", "expired"] as const)("C10 opening a show refills a %s title after TMDB recovers", async (state) => {
  const id = await entry();
  if (state === "pending") {
    await db.delete(titles);
    await db.insert(titles).values({ mediaType: "tv", tmdbId, state });
  } else {
    await db.update(titles).set({ refreshedAt: daysAgo(151) });
  }
  catalog([season(1, [episode(11, 1, 1)])]);
  expect(await dal.getShow(id)).toMatchObject({
    header: { title: { name: "Signal", year: 2001, posterUrl: "https://image.tmdb.org/t/p/w500/signal.jpg" } },
  });
});

test("getShowSeason opens the requested season with an empty membership cache", async () => {
  const id = await entry({ progressRevision: 7 });
  await tick(id, 21, 2, 1);
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)])]);

  expect.soft(await dal.getShowSeason(id, 2)).toMatchObject({
    seasonNumber: 2, progressRevision: 7, unavailable: false, episodes: [{ id: 21, ticked: true }],
  });
  expect.soft(fetchTmdb.mock.calls.map(([input]) => new URL(String(input)).pathname))
    .toEqual(["/3/tv/603", "/3/tv/603/season/2"]);
  expect.soft(await getCache().get(summaryKey)).toContainEqual({ id: 702, seasonNumber: 2, episodeCount: 1 });
});

test("getShowSeason reports unavailable when TMDB cannot refill membership", async () => {
  const id = await entry({ progressRevision: 7 });

  expect.soft(await dal.getShowSeason(id, 2)).toEqual({
    seasonNumber: 2, progressRevision: 7, unavailable: true, episodes: [], fetchedAt: null, coverage: [], seasonCount: null, seasonCountAt: null,
    status: "watching", updatedAt: expect.any(Date), headerRevision: 0, rating: 85, take: "Private take",
  });
  expect.soft(fetchTmdb.mock.calls.map(([input]) => String(input)))
    .toEqual(["https://api.themoviedb.org/3/tv/603?"]);
});

test("S2 cold and warm season reads refuse a season missing from the owned show before requesting episodes", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1)]), season(3, [episode(31, 3, 1)])]);
  expect.soft(await dal.getShowSeason(id, 2)).toBeNull();
  expect.soft(fetchTmdb.mock.calls.map(([input]) => String(input)))
    .toEqual(["https://api.themoviedb.org/3/tv/603?"]);
  await dal.getShow(id);
  fetchTmdb.mockClear();
  expect.soft(await dal.getShowSeason(id, 2)).toBeNull();
  expect.soft(fetchTmdb).not.toHaveBeenCalled();
});

test("N1 page and season action expose the timestamps of their TMDB lists", async () => {
  const first = new Date();
  const second = new Date(+first + 1000);
  vi.setSystemTime(first);
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1)])]);
  const page = await dal.getShow(id);
  expect.soft(page?.openSeason).toMatchObject({ fetchedAt: first });
  vi.setSystemTime(second);
  const { loadShowSeasonAction } = await import("../app/actions/entries");
  expect(await loadShowSeasonAction(id, 1)).toMatchObject({ fetchedAt: second });
});

test("F6 AC9 grid joins by episode ID across renumbering and marks sparse, unaired and unavailable cells", async () => {
  const id = await entry();
  await db.update(titles).set({ lastAiredSeason: 1 });
  const utcToday = new Date().toISOString().slice(0, 10);
  catalog([
    season(0, [episode(1, 0, 1)]),
    season(1, [episode(19, 1, 1), episode(11, 1, 3, utcToday), episode(14, 1, 4, null), episode(15, 1, 5, future)]),
    season(2, [episode(21, 2, 1, future)]),
    { ...season(3, [episode(31, 3, 1)]), episode_count: 2 },
  ]);
  await db.insert(episodeTicks).values({
    entryId: id, userId: owner, tmdbEpisodeId: 11, seasonNumber: 1, episodeNumber: 1, rating: 0, verifiedAt: daysAgo(1),
  });

  expect.soft((await dal.getShow(id))?.ratingsGrid).toMatchObject({ source: "catalogue", columns: [
    { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells: [
      { tmdbEpisodeId: 19, episodeNumber: 1, state: "unrated", rating: null },
      { tmdbEpisodeId: 11, episodeNumber: 3, state: "rated", rating: 0 },
      { tmdbEpisodeId: 14, episodeNumber: 4, state: "unaired", rating: null },
      { tmdbEpisodeId: 15, episodeNumber: 5, state: "unaired", rating: null },
    ] },
    { seasonNumber: 3, firstEpisodeNumber: 1, unavailable: true, cells: [] },
  ] });
  expect(fetchTmdb.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("append_to_response")))
    .toEqual([null, "season/0,season/1,season/2,season/3"]);
});

test("F6 AC9 101 episodes wrap every 25 slots with two cold TMDB calls and zero on a warm catalogue hit", async () => {
  const id = await entry();
  await db.update(titles).set({ lastAiredSeason: 1, seasonCount: 1 });
  catalog([season(1, Array.from({ length: 101 }, (_, index) => episode(index + 100, 1, index + 1)))]);
  const tmdb = await import("../lib/tmdb");
  const loadCatalogue = tmdb.getShowCatalog;
  // Vitest does not run Next's remote cache transform. Replay the catalogue from the cold DAL read.
  const cached = vi.spyOn(tmdb, "getShowCatalog").mockImplementation((...args) => {
    const result = loadCatalogue(...args);
    cached.mockReturnValue(result);
    return result;
  });
  try {
    const cold = await dal.getShow(id);
    expect.soft(fetchTmdb).toHaveBeenCalledTimes(2);
    expect.soft(cold?.ratingsGrid?.columns.map(({ firstEpisodeNumber, cells }) => [
      firstEpisodeNumber, cells.length, cells[0]?.episodeNumber, cells.at(-1)?.episodeNumber,
    ])).toEqual([[1, 25, 1, 25], [26, 25, 26, 50], [51, 25, 51, 75], [76, 25, 76, 100], [101, 1, 101, 101]]);
    fetchTmdb.mockClear();
    expect.soft((await dal.getShow(id))?.ratingsGrid).toEqual(cold?.ratingsGrid);
    expect(fetchTmdb).not.toHaveBeenCalled();
  } finally {
    cached.mockRestore();
  }
});

test.each([
  {
    name: "continuing episodes E63–E136",
    seasonNumber: 2,
    windows: [
      { firstEpisodeNumber: 63, episodeNumbers: Array.from({ length: 25 }, (_, index) => 63 + index) },
      { firstEpisodeNumber: 88, episodeNumbers: Array.from({ length: 25 }, (_, index) => 88 + index) },
      { firstEpisodeNumber: 113, episodeNumbers: Array.from({ length: 24 }, (_, index) => 113 + index) },
    ],
  },
  {
    name: "a single column for E137–E148",
    seasonNumber: 3,
    windows: [{ firstEpisodeNumber: 137, episodeNumbers: Array.from({ length: 12 }, (_, index) => 137 + index) }],
  },
  {
    name: "sparse episodes starting at E1",
    seasonNumber: 1,
    windows: [
      { firstEpisodeNumber: 1, episodeNumbers: [1, 3, 25] },
      { firstEpisodeNumber: 26, episodeNumbers: [28] },
      { firstEpisodeNumber: 76, episodeNumbers: [76] },
    ],
  },
])("F6 ISSUE-001 ratings windows for $name", async ({ seasonNumber, windows }) => {
  const id = await entry();
  const episodes = windows.flatMap(({ episodeNumbers }) =>
    episodeNumbers.map((number) => episode(number, seasonNumber, number)));
  const columns = windows.map(({ firstEpisodeNumber, episodeNumbers }) => ({
    seasonNumber, firstEpisodeNumber, cells: episodeNumbers.map((episodeNumber) => ({ episodeNumber })),
  }));

  catalog([season(seasonNumber, episodes)]);
  expect.soft((await dal.getShow(id))?.ratingsGrid).toMatchObject({ source: "catalogue", columns });

  await db.insert(episodeTicks).values(episodes.map(({ id: tmdbEpisodeId, episode_number: episodeNumber }) => ({
    entryId: id, userId: owner, tmdbEpisodeId, seasonNumber, episodeNumber, rating: 86, verifiedAt: daysAgo(1),
  })));
  outage();
  expect((await dal.getShow(id))?.ratingsGrid).toMatchObject({ source: "copies", columns });
});

test("F6 AC9 the first show read returns corrected favourite copies and hides missing ones", async () => {
  const stored = daysAgo(2);
  const id = await entry({
    progressRevision: 7,
    favouriteEpisodeTmdbId: 11, favouriteEpisodeSeason: 1, favouriteEpisodeNumber: 1,
    favouriteEpisodeName: "Old name", favouriteEpisodeVerifiedAt: stored, favouriteEpisodeObservedAt: stored,
    favouriteSeasonTmdbId: 703, favouriteSeasonNumber: 3, favouriteSeasonVerifiedAt: stored, favouriteSeasonObservedAt: stored,
  });
  catalog([season(2, [{ ...episode(11, 2, 4), name: "Current name" }])]);

  expect((await dal.getShow(id))?.ratingsGrid).toMatchObject({
    favouriteEpisode: { tmdbEpisodeId: 11, seasonNumber: 2, episodeNumber: 4, name: "Current name" },
    favouriteSeason: { tmdbSeasonId: 703, seasonNumber: null },
  });
});

test("F6 AC14 outage returns only fresh rated copies and disables rating and starring", async () => {
  const id = await entry({
    progressRevision: 7,
    favouriteEpisodeTmdbId: 21, favouriteEpisodeObservedAt: daysAgo(2), favouriteEpisodeMissing: true,
    favouriteSeasonTmdbId: 703, favouriteSeasonNumber: 3,
    favouriteSeasonVerifiedAt: daysAgo(151), favouriteSeasonObservedAt: daysAgo(151),
  });
  const rated = { entryId: id, userId: owner, seasonNumber: 2, rating: 86, verifiedAt: daysAgo(2) };
  await db.insert(episodeTicks).values([
    { ...rated, tmdbEpisodeId: 21, episodeNumber: 28 },
    { ...rated, tmdbEpisodeId: 22, episodeNumber: 29, verifiedAt: daysAgo(151) },
    { ...rated, tmdbEpisodeId: 23, episodeNumber: 30, missingAt: daysAgo(1) },
    { ...rated, tmdbEpisodeId: 24, episodeNumber: 31, missingAt: rated.verifiedAt },
    { ...rated, tmdbEpisodeId: 25, episodeNumber: 32, rating: null },
    { entryId: id, userId: owner, tmdbEpisodeId: 26, rating: 100 },
  ]);

  expect.soft((await dal.getShow(id))?.ratingsGrid).toMatchObject({
    source: "copies",
    favouriteEpisode: { tmdbEpisodeId: 21, seasonNumber: null, episodeNumber: null, name: null },
    favouriteSeason: { tmdbSeasonId: 703, seasonNumber: null },
    columns: [{ seasonNumber: 2, firstEpisodeNumber: 28, unavailable: false, cells: [
      { tmdbEpisodeId: 21, episodeNumber: 28, state: "rated", rating: 86 },
    ] }],
  });
  expect.soft(await dal.getShowSeason(id, 2)).toMatchObject({
    progressRevision: 7, unavailable: true, episodes: [],
  });
  expect(fetchTmdb.mock.calls.map(([input]) => new URL(String(input)).pathname)).toEqual(["/3/tv/603", "/3/tv/603"]);
});

test("F6 AC15 grid and season reads carry the saved and cleared score for the same ID at the locked revision", async () => {
  const id = await entry();
  const foreign = await entry({ userId: other });
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 2), episode(22, 2, 3)])]);
  await db.insert(episodeTicks).values({
    entryId: foreign, userId: other, seasonNumber: 2, episodeNumber: 2, tmdbEpisodeId: 21, verifiedAt: daysAgo(1), rating: 100,
  });
  const { rateEpisodeAction, loadShowSeasonAction } = await import("../app/actions/entries");
  const input = new FormData();
  input.set("id", id);
  input.set("seasonNumber", "2");
  input.set("tmdbEpisodeId", "21");
  input.set("rating", "8.5");

  expect.soft(await dal.getShow(id)).toMatchObject({ openSeason: { seasonNumber: 1 } });
  expect.soft(await rateEpisodeAction(input)).toMatchObject({ ok: true, entry: { progressRevision: 1 } });
  const oldSeason = await loadShowSeasonAction(id, 2);
  const oldShow = await dal.getShow(id);
  expect.soft(oldSeason).toMatchObject({ progressRevision: 1, episodes: [
    { id: 21, rating: 85, ticked: true }, { id: 22, rating: null, ticked: false },
  ] });
  expect.soft(oldShow?.openSeason).toMatchObject({ episodes: [{ id: 21, rating: 85 }, { id: 22, rating: null }] });
  expect.soft(oldShow?.ratingsGrid).toMatchObject({ columns: [
    { seasonNumber: 1 }, { seasonNumber: 2, cells: [{ tmdbEpisodeId: 21, rating: 85 }, { tmdbEpisodeId: 22, rating: null }] },
  ] });

  input.set("rating", "");
  expect.soft(await rateEpisodeAction(input)).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  const reloaded = await dal.getShow(id);
  const seasonAfterClear = await loadShowSeasonAction(id, 2);
  expect.soft(reloaded?.ratingsGrid).toMatchObject({ columns: [
    { seasonNumber: 1 }, { seasonNumber: 2, cells: [{ tmdbEpisodeId: 21, state: "unrated", rating: null }, { tmdbEpisodeId: 22 }] },
  ] });
  expect.soft(seasonAfterClear).toMatchObject({ progressRevision: 2, episodes: [{ id: 21, rating: null, ticked: true }, { id: 22 }] });
  expect.soft(seasonAfterClear?.progressRevision).toBeGreaterThan(oldSeason?.progressRevision ?? Infinity);
  viewer = other;
  expect(await loadShowSeasonAction(id, 2)).toBeNull();
});

test("F6 AC11 card extras follow take, progress and favourite priority in the card query with zero TMDB calls", async () => {
  const stamp = daysAgo(1);
  const namedEpisode = {
    favouriteEpisodeTmdbId: 514, favouriteEpisodeSeason: 5, favouriteEpisodeNumber: 14,
    favouriteEpisodeName: "Arrival", favouriteEpisodeVerifiedAt: stamp, favouriteEpisodeObservedAt: stamp,
  };
  const favouriteSeason = {
    favouriteSeasonTmdbId: 705, favouriteSeasonNumber: 5,
    favouriteSeasonVerifiedAt: stamp, favouriteSeasonObservedAt: stamp,
  };
  const episodeExtra = { kind: "favourite-episode", label: "S5E14 · Arrival" };
  const seasonExtra = { kind: "favourite-season", seasonNumber: 5 };
  const ratedCopy = {
    userId: owner, tmdbEpisodeId: 204, seasonNumber: 2, episodeNumber: 4, verifiedAt: stamp, rating: 95,
  };
  const topEpisode = { kind: "top-rated-episode", seasonNumber: 2, episodeNumber: 4, rating: 95 };
  const topSeason = { kind: "top-rated-season", seasonNumber: 1, rating: 75 };
  const cases = [
    { fields: { status: "watching", ...namedEpisode, ...favouriteSeason }, ticks: [ratedCopy], progress: "S5E14", extras: [episodeExtra] },
    { fields: favouriteSeason, ticks: [ratedCopy], extras: [seasonExtra] },
    { fields: { take: null, ...namedEpisode, ...favouriteSeason }, extras: [episodeExtra, seasonExtra] },
    { fields: { take: null, ...namedEpisode, favouriteEpisodeName: null }, ticks: [ratedCopy], ratedSeason: true,
      extras: [{ kind: "favourite-episode", label: "S5E14" }] },
    { fields: { take: null, ...favouriteSeason }, extras: [seasonExtra] },
    { fields: { take: null }, extras: [{ kind: "top-rated-season", seasonNumber: 1, rating: 75 }] },
    { fields: { take: null }, extras: [] },
    { fields: { take: null, status: "watching", ...namedEpisode, ...favouriteSeason }, extras: [] },
    { fields: {}, extras: [] },
    { fields: { ...favouriteSeason, ...namedEpisode,
      favouriteEpisodeVerifiedAt: daysAgo(151), favouriteEpisodeObservedAt: daysAgo(151) }, extras: [seasonExtra] },
    { fields: {}, ticks: [ratedCopy], ratedSeason: true, extras: [topEpisode] },
    { fields: {}, ticks: [{ ...ratedCopy, rating: null }], ratedSeason: true, extras: [topSeason] },
    { fields: { take: null, ...favouriteSeason }, ticks: [ratedCopy], extras: [topEpisode, seasonExtra] },
    { fields: { take: null }, ratedSeason: true, extras: [topEpisode, topSeason], ticks: [
      { ...ratedCopy, tmdbEpisodeId: 301, seasonNumber: 3, episodeNumber: 1 },
      { ...ratedCopy, tmdbEpisodeId: 205, episodeNumber: 5 },
      { ...ratedCopy, tmdbEpisodeId: 101, seasonNumber: 1, episodeNumber: 1, rating: 90 },
      { ...ratedCopy, tmdbEpisodeId: 201, episodeNumber: 1, rating: 100, verifiedAt: daysAgo(151) },
      { ...ratedCopy, tmdbEpisodeId: 202, episodeNumber: 2, rating: 100, missingAt: stamp },
      { ...ratedCopy, tmdbEpisodeId: 203, episodeNumber: 3, rating: 100, userId: other },
      ratedCopy,
    ] },
    { fields: { take: null, ...namedEpisode, favouriteEpisodeSeason: null, favouriteEpisodeNumber: null,
      favouriteEpisodeName: null, favouriteEpisodeVerifiedAt: null, favouriteEpisodeMissing: true,
      ...favouriteSeason, favouriteSeasonVerifiedAt: daysAgo(151), favouriteSeasonObservedAt: daysAgo(151) },
      ticks: [{ ...ratedCopy, rating: 0 }], ratedSeason: true, extras: [{ ...topEpisode, rating: 0 }, topSeason] },
    { fields: { status: "watchlist", take: null, rating: null }, ticks: [ratedCopy], ratedSeason: true, extras: [] },
  ] as const;
  const ids: string[] = [];
  for (const [index, example] of cases.entries()) {
    const key = tmdbId + index;
    if (index) await db.insert(titles).values(title({ tmdbId: key }));
    const entryId = await entry({ status: "watched", ...example.fields, tmdbId: key });
    ids.push(entryId);
    if ("ticks" in example) await db.insert(episodeTicks).values(example.ticks.map((copy) => ({ ...copy, entryId })));
    if ("ratedSeason" in example) await rate(entryId, 701, 1);
  }
  await tick(ids[0], 514, 5, 14);
  await rate(ids[5], 702, 2);
  await rate(ids[5], 701, 1);
  await db.insert(seasonRatings).values([
    { entryId: ids[5], userId: owner, tmdbSeasonId: 703, seasonNumber: 3, rating: 100, verifiedAt: daysAgo(151) },
    { entryId: ids[5], userId: owner, tmdbSeasonId: 704, rating: 100 },
    { entryId: ids[7], userId: owner, tmdbSeasonId: 705, seasonNumber: 5, rating: 100, verifiedAt: stamp },
  ]);
  const foreign = await entry({ userId: other, tmdbId: tmdbId + 5 });
  await db.insert(episodeTicks).values({ ...ratedCopy, entryId: foreign, userId: other, rating: 100 });
  await db.insert(seasonRatings).values({
    entryId: foreign, userId: other, tmdbSeasonId: 703, seasonNumber: 3, rating: 100, verifiedAt: stamp,
  });
  await db.insert(titles).values(title({ mediaType: "movie", medium: "Film", lastAiredSeason: null, seasonCount: null }));
  const film = await entry({ mediaType: "movie", status: "watched" });

  logQuery.mockClear();
  const { items } = await library();
  expect.soft(items).toHaveLength(cases.length + 1);
  for (const [index, example] of cases.entries()) {
    expect.soft(items.find(({ id }) => id === ids[index]), `card case ${index + 1}`).toMatchObject({
      progress: "progress" in example ? example.progress : null, showExtras: example.extras,
    });
  }
  expect.soft(items.find(({ id }) => id === film)).not.toHaveProperty("showExtras");
  const reads = logQuery.mock.calls.map(([query]) => query).filter((query) => /^(select|with)\b/i.test(query));
  expect.soft(reads).toHaveLength(1);
  expect.soft(reads[0]).toContain('"episode_ticks"');
  expect.soft(reads[0]).toContain('"season_ratings"');
  expect(fetchTmdb).not.toHaveBeenCalled();
});
