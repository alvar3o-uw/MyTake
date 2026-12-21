import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { getCache } from "@vercel/functions";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as dal from "../lib/dal";
import { asTick, confirmWrite, emptyReconciliation, receivePage, receiveRead, reconcile, retirePending, recoverRatingsGrid, type Change } from "../app/shows/[id]/reconcile";
import { entries, episodeTicks, seasonRatings, titles, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: { id: owner } }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const db = drizzle(pg);
const owner = randomUUID();

const tmdbId = 603;
const past = "2001-01-01";
const future = "9999-12-31";
const day = 86_400_000;
const fetchTmdb = vi.fn<typeof fetch>();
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

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchTmdb);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values([
    { id: owner, name: "Owner", email: "owner@example.test" },
  ]);
});

beforeEach(async () => {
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


test("header saves from two tabs increment only the header revision when fields change", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2)])]);
  const initial = (await dal.getShow(id))!.header;
  const first = await dal.saveEntryField(id, "rating", "8.4");
  expect(first).toMatchObject({ ok: true, entry: { headerRevision: 1, rating: 84, progressRevision: 0, updatedAt: initial.updatedAt } });
  const second = await dal.saveEntryField(id, "take", "Second tab");
  expect(second).toMatchObject({ ok: true, entry: { headerRevision: 2, rating: 84, take: "Second tab", progressRevision: 0, updatedAt: initial.updatedAt } });
  expect(await dal.saveEntryField(id, "take", "Second tab")).toMatchObject({ ok: true, entry: { headerRevision: 2, updatedAt: initial.updatedAt } });
  expect(await dal.tickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 })).toMatchObject({ ok: true, entry: { headerRevision: 2, progressRevision: 1 } });
  const rated = await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" });
  expect(rated).toMatchObject({ ok: true, entry: { headerRevision: 2, progressRevision: 2 } });
  const ask = await dal.untickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 });
  if (ask.ok || ask.error !== "confirm-needed") throw new Error("Expected confirmation");
  expect(await dal.saveEntryField(id, "rating", "7.3")).toMatchObject({ ok: true, entry: { headerRevision: 3, progressRevision: 2 } });
  expect(await dal.untickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, confirmation: ask.confirmation }))
    .toMatchObject({ ok: true, entry: { headerRevision: 3, progressRevision: 3 } });
  expect(await dal.setShowStatus(id, "watchlist", 3, 3)).toMatchObject({ ok: true, entry: { headerRevision: 4, progressRevision: 3, rating: null, take: null } });
  expect(await dal.setShowStatus(id, "watchlist")).toMatchObject({ ok: true, entry: { headerRevision: 4, progressRevision: 3 } });
});

test("usable and unavailable season reads convey the locked reset revision, timestamp and status", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)])]);
  await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" });
  const reset = await dal.setShowStatus(id, "watchlist", 1, 0);
  if (!reset.ok) throw new Error("Expected reset");
  expect(await dal.getShowSeason(id, 1)).toMatchObject({ progressRevision: 2, status: "watchlist",
    updatedAt: reset.entry.updatedAt, watchlistAt: reset.entry.updatedAt, unavailable: false,
    episodes: [{ id: 11, ticked: false, rating: null }] });
  await getCache().delete(summaryKey);
  outage();
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ unavailable: true, episodes: [], progressRevision: 2,
    status: "watchlist", updatedAt: reset.entry.updatedAt, watchlistAt: reset.entry.updatedAt });
  const restart = await dal.setShowStatus(id, "watching");
  if (!restart.ok) throw new Error("Expected restart");
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ status: "watching", progressRevision: 2, updatedAt: restart.entry.updatedAt });
});

test("a previously observed Clear survives a later unavailable grid season", async () => {
  const { emptyReconciliation, receivePage, receiveRead, reconcile } = await import("../app/shows/[id]/reconcile");
  const id = await entry();
  const lists = [season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1), episode(22, 2, 2)])];
  catalog(lists);
  expect(await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" }))
    .toMatchObject({ ok: true, entry: { progressRevision: 1 } });
  const initial = (await dal.getShow(id))!;
  const oldRead = (await dal.getShowSeason(id, 1))!;
  let state = receiveRead(receivePage(emptyReconciliation, initial), oldRead);
  expect(reconcile(initial, state).ratingOf(11)).toBe(82);

  expect(await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "" }))
    .toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  const cleared = (await dal.getShow(id))!;
  state = receivePage(state, cleared);
  expect(reconcile(cleared, state).ratingOf(11)).toBeNull();

  expect(await dal.setFavouriteSeason({ id, seasonNumber: 2, tmdbSeasonId: 702 }))
    .toMatchObject({ ok: true, entry: { progressRevision: 3 } });
  vi.setSystemTime(Date.now() + day);
  catalog(lists, 1);
  const partial = (await dal.getShow(id))!;
  expect(partial).toMatchObject({ header: { progressRevision: 3 },
    ratingsGrid: { columns: [{ seasonNumber: 1, unavailable: true, cells: [] }, { seasonNumber: 2, unavailable: false }] } });
  state = receivePage(state, partial);
  expect(reconcile(partial, state).ratingOf(11)).toBeNull();
});

test("an older catalogue's wrong position cannot make a moved saved tick disappear", async () => {
  const { emptyReconciliation, receivePage, receiveRead, reconcile } = await import("../app/shows/[id]/reconcile");
  const id = await entry({ progressRevision: 1 });
  const current = [season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1), episode(22, 2, 2)])];
  catalog(current);
  const freshTime = new Date();
  // Episode 21 has a verified tick in S2E1 in the newer catalogue.
  await db.insert(episodeTicks).values({ entryId: id, userId: owner, tmdbEpisodeId: 21, seasonNumber: 2,
    episodeNumber: 1, rating: 82, verifiedAt: freshTime });
  const initial = (await dal.getShow(id))!;
  expect(initial).toMatchObject({ header: { progressRevision: 1 },
    ticks: [{ tmdbEpisodeId: 21, seasonNumber: 2, episodeNumber: 1 }] });
  expect(await dal.setFavouriteSeason({ id, seasonNumber: 2, tmdbSeasonId: 702 }))
    .toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  // Reproduce an old catalogue payload with its earlier fetchedAt but a read taken under the newer progress revision.
  vi.setSystemTime(+freshTime - day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(11, 1, 1), episode(21, 1, 2)]), season(2, [episode(22, 2, 2)])]);
  const oldPosition = (await dal.getShowSeason(id, 1))!;
  expect(oldPosition).toMatchObject({ progressRevision: 2, episodes: [
    { id: 11, ticked: false }, { id: 21, seasonNumber: 1, episodeNumber: 2, ticked: false, rating: 82,
      savedTick: { tmdbEpisodeId: 21, seasonNumber: 2, episodeNumber: 1 } },
  ] });
  const currentRow = (await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id)))[0];
  expect(currentRow).toMatchObject({ tmdbEpisodeId: 21, seasonNumber: 2, episodeNumber: 1, rating: 82 });
  const state = receiveRead(receivePage(emptyReconciliation, initial), oldPosition);
  const result = reconcile(initial, state);
  expect(result.progress.ticks.get(21)).toEqual({ id: 21, seasonNumber: 2, episodeNumber: 1 });
});

test("bulk tick replies verify already ticked episodes and a no-change Watched verifies none", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2)]), season(2, [episode(21, 2, 1)])]);
  await dal.tickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 });
  expect(await dal.tickUpToSeason({ id, seasonNumber: 1, tmdbSeasonId: 701 })).toMatchObject({
    ok: true, coverage: [
      { tmdbEpisodeId: 11, tick: { tmdbEpisodeId: 11, seasonNumber: 1, episodeNumber: 1 } },
      { tmdbEpisodeId: 12, tick: { tmdbEpisodeId: 12, seasonNumber: 1, episodeNumber: 2 } },
    ],
  });
  expect(await dal.setShowStatus(id, "watched")).toMatchObject({
    ok: true, coverage: [
      { tmdbEpisodeId: 11, tick: { tmdbEpisodeId: 11, seasonNumber: 1, episodeNumber: 1 } },
      { tmdbEpisodeId: 12, tick: { tmdbEpisodeId: 12, seasonNumber: 1, episodeNumber: 2 } },
      { tmdbEpisodeId: 21, tick: { tmdbEpisodeId: 21, seasonNumber: 2, episodeNumber: 1 } },
    ],
  });
  expect(await dal.setShowStatus(id, "watched")).toMatchObject({ ok: true, coverage: [] });
  expect(await dal.untickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 })).toMatchObject({
    ok: true, coverage: [{ tmdbEpisodeId: 11, tick: null }],
  });
});

test.each([false, true])("season read states saved visibility independently of its airing flag (saved aired: %s)", async (aired) => {
  const id = await entry();
  const start = Date.now();
  catalog([season(1, [episode(11, 1, 1)])]);
  await dal.tickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 });
  vi.setSystemTime(start + day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(11, 1, 1, aired ? past : "9999-12-31")])]);
  await dal.getShow(id);
  vi.setSystemTime(start);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(11, 1, 1, aired ? "9999-12-31" : past)])]);
  expect(await dal.getShowSeason(id, 1)).toMatchObject({
    coverage: [{ tmdbEpisodeId: 11, tick: aired ? { tmdbEpisodeId: 11, seasonNumber: 1, episodeNumber: 1 } : null }],
  });
});

test("a complete catalogue timestamps removed ticks and explicitly reports its season count", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1)])]);
  await dal.tickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 });
  vi.setSystemTime(Date.now() + day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(12, 1, 2, "9999-12-31")])]);
  expect(await dal.getShow(id)).toMatchObject({
    seasonCount: 1, completeAt: expect.any(Date),
    coverage: [{ tmdbEpisodeId: 11, tick: null, observedAt: expect.any(Date) }],
  });
});

test.each([false, true])("an acknowledged Tick Up to Season covers the folded season across range replies (newer first: %s)", async newerFirst => {
  const id = await entry();
  const lists = [
    season(1, [episode(11, 1, 1), episode(12, 1, 2)]),
    season(2, [episode(21, 2, 1), episode(22, 2, 2)]),
    season(3, [episode(31, 3, 1), episode(32, 3, 2)]),
  ];
  catalog(lists);
  for (const [seasonNumber, tmdbEpisodeId] of [[1,11],[1,12],[2,21],[3,31]]) {
    expect(await dal.tickEpisode({ id, seasonNumber, tmdbEpisodeId })).toMatchObject({ ok: true });
  }
  const initial = (await dal.getShow(id))!;
  expect(initial).toMatchObject({ header: { status: "watching", progressRevision: 4 }, openSeason: { seasonNumber: 3 } });
  const firstSeason = (await dal.getShowSeason(id, 1))!;
  const oldToken = Symbol(), bulkToken = Symbol();
  const old: Change = { kind: "untick-from", from: asTick(firstSeason.episodes[1]) };
  // Season 2 is folded and unread. The screen's prediction includes only the known season 1 rows.
  const bulk: Change = { kind: "tick", episodes: firstSeason.episodes.map(asTick) };
  let state = receiveRead(receivePage(emptyReconciliation, initial), firstSeason);
  state = { ...state, pending: new Map<symbol, Change>([[oldToken, old], [bulkToken, bulk]]) };

  const removed = await dal.untickFromHere({ id, seasonNumber: 1, tmdbEpisodeId: 12 });
  if (!removed.ok) throw new Error("Expected successful range untick");
  expect(removed.entry.progressRevision).toBe(5);
  const saved = await dal.tickUpToSeason({ id, seasonNumber: 2, tmdbSeasonId: 702 });
  if (!saved.ok) throw new Error("Expected successful bulk tick");
  expect(saved.entry.progressRevision).toBe(6);
  const page = (await dal.getShow(id))!;
  expect(page.ticks.map(one => one.tmdbEpisodeId)).toEqual([11,12,21,22]);

  if (!newerFirst) {
    state = retirePending(state, oldToken, old, removed.coverage);
    state = confirmWrite(state, { kind: "progress", change: old, coverage: removed.coverage, entry: removed.entry });
  }
  state = retirePending(state, bulkToken, bulk, saved.coverage);
  state = confirmWrite(state, { kind: "progress", change: bulk, coverage: saved.coverage, entry: saved.entry });
  state = receivePage(state, page);
  const shown = [...reconcile(page, state).progress.ticks.keys()].sort((a,b) => a-b);
  console.log("actual R6 full tick snapshot with R5 range reply held", {
    server: page.ticks.map(one => one.tmdbEpisodeId), confirmed: [...reconcile(page, state).base.ticks.keys()],
    shown, deletedByEarlier: removed.deletedTmdbEpisodeIds,
  });
  expect(shown).toEqual([11,12,21,22]);
});

test.each([false, true])("Watched confirms only the aired episodes the server verified (page first: %s)", async pageFirst => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2)])]);
  const initial = (await dal.getShow(id))!;
  const predicted: Change = { kind: "status", status: "watched", episodes: initial.openSeason!.episodes.filter(one => one.aired).map(asTick) };
  // A catalogue correction postpones E2 before the server verifies the Watched move.
  vi.setSystemTime(Date.now() + day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2, future)])]);
  const saved = await dal.setShowStatus(id, "watched");
  if (!saved.ok) throw new Error("Expected Watched move");
  const actual = (await dal.getShow(id))!;
  expect(actual.ticks.map(t => t.tmdbEpisodeId)).toEqual([11]);
  const initialState = receivePage(emptyReconciliation, initial);
  const state = pageFirst ? receivePage(initialState, actual) : initialState;
  const result = reconcile(initial, confirmWrite(state, { kind: "progress", change: predicted, coverage: saved.coverage, entry: saved.entry }));
  console.log("Watched response with stale client prediction", {
    revision: saved.entry.progressRevision, server: actual.ticks.map(t => t.tmdbEpisodeId), shown: [...result.base.ticks.keys()],
  });
  expect([...result.base.ticks.keys()]).toEqual([11]);
});

test.each([[false, false], [false, true], [true, false], [true, true]])("a stale airing flag at the same position cannot change the saved tick visibility (current aired: %s, read first: %s)", async (currentAired, readFirst) => {
  const start = new Date();
  const id = await entry();
  // First save an actual rating/tick with an aired episode.
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1), episode(22, 2, 2)])]);
  expect(await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" })).toMatchObject({ ok: true });
  // The current catalogue verified whether it is aired. An earlier cached list says the opposite.
  vi.setSystemTime(+start + day);
  await getCache().delete(summaryKey);
  const current = [season(1, [episode(11, 1, 1, currentAired ? past : future)]), season(2, [episode(21, 2, 1), episode(22, 2, 2)])];
  catalog(current);
  const page = (await dal.getShow(id))!;
  expect(page.ticks.some(t => t.tmdbEpisodeId === 11)).toBe(currentAired);
  expect(await dal.setFavouriteSeason({ id, seasonNumber: 2, tmdbSeasonId: 702 })).toMatchObject({ ok: true });
  vi.setSystemTime(+start);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(11, 1, 1, currentAired ? future : past)]), ...current.slice(1)]);
  const stale = (await dal.getShowSeason(id, 1))!;
  const row = (await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id)))[0];
  const shown = reconcile(page, (readFirst ? receivePage(receiveRead(emptyReconciliation, stale), page) : receiveRead(receivePage(emptyReconciliation, page), stale))).base.ticks.has(11);
  console.log("stale season airing flag versus saved copy", {
    currentAired, revisions: [page.header.progressRevision, stale.progressRevision],
    readAired: stale.episodes[0].aired, readTicked: stale.episodes[0].ticked, savedTick: stale.episodes[0].savedTick,
    rowAired: row.missingAt === null, shown,
  });
  expect(row.missingAt === null).toBe(currentAired);
  expect(shown).toBe(currentAired);
});

test.each([false, true])("a complete same-revision page with the last aired episode removed must hide the old tick (late read: %s)", async lateRead => {
  const start = Date.now();
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2, future)])]);
  expect(await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" })).toMatchObject({ ok: true, entry: { progressRevision: 1 } });
  const initial = (await dal.getShow(id))!;
  const held = (await dal.getShowSeason(id, 1))!;
  expect(held.episodes[0].ticked).toBe(true);

  vi.setSystemTime(start + day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(12, 1, 2, future)])]);
  const fresh = (await dal.getShow(id))!;
  expect(fresh).toMatchObject({ header: { progressRevision: initial.header.progressRevision }, unavailable: false, airedCount: 0, ticks: [], openSeason: null });
  const first = receivePage(emptyReconciliation, initial);
  const state = lateRead ? receiveRead(receivePage(first, fresh), held) : receivePage(receiveRead(first, held), fresh);
  const shown = [...reconcile(fresh, state).base.ticks.keys()];
  console.log("deletion at unchanged progress revision", {
    lateRead, revision: fresh.header.progressRevision, oldReadAt: held.fetchedAt, newAiredCount: fresh.airedCount,
    grid: fresh.ratingsGrid.columns, currentTicks: fresh.ticks, shown,
  });
  expect(shown).toEqual([]);
});

test.each([false, true])("a newer page's moved rated episode stays in Ratings over an older partial page (newer first: %s)", async newerFirst => {
  const id = await entry();
  const oldLists = [season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1), episode(22, 2, 2)])];
  catalog(oldLists);
  expect(await dal.rateEpisode({ id, seasonNumber: 2, tmdbEpisodeId: 21, rating: "8.2" })).toMatchObject({ ok: true });
  // An older page request had an unavailable destination season.
  vi.setSystemTime(Date.now() + day);
  await getCache().delete(summaryKey);
  catalog(oldLists, 1);
  const older = (await dal.getShow(id))!;
  expect(older.ratingsGrid.columns[0]).toMatchObject({ seasonNumber: 1, unavailable: true });

  vi.setSystemTime(Date.now() + day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(11, 1, 1), episode(21, 1, 2)]), season(2, [episode(22, 2, 1)])]);
  expect(await dal.setFavouriteSeason({ id, seasonNumber: 2, tmdbSeasonId: 702 })).toMatchObject({ ok: true });
  const fresh = (await dal.getShow(id))!;
  expect(fresh.ratingsGrid.columns[0].cells).toContainEqual({ tmdbEpisodeId: 21, episodeNumber: 2, state: "rated", rating: 82 });
  const state = (newerFirst ? [fresh, older] : [older, fresh]).reduce(receivePage, emptyReconciliation);
  const result = recoverRatingsGrid(older.ratingsGrid, state);
  const positions = result.columns.flatMap(column => column.cells.filter(cell => cell.tmdbEpisodeId === 21).map(cell => [column.seasonNumber, cell.episodeNumber]));
  console.log("moved rated episode on a late partial page", {
    revisions: [older.header.progressRevision, fresh.header.progressRevision],
    showRating: reconcile(older, state).ratingOf(21), priorLocation: [2,1], newestLocation: [1,2], positions,
    columns: result.columns.map(column => ({ season: column.seasonNumber, unavailable: column.unavailable, cells: column.cells.map(c => c.tmdbEpisodeId) })),
  });
  expect(positions).toEqual([[1,2]]);
});

test.each([false, true])("a season that starts airing can enter Ratings from an on-demand read (read first: %s)", async readFirst => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1, future)], future)]);
  const page = (await dal.getShow(id))!;
  expect(page.ratingsGrid.columns.map(c => c.seasonNumber)).toEqual([1]);
  vi.setSystemTime(Date.now() + day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)])]);
  expect(await dal.rateEpisode({ id, seasonNumber: 2, tmdbEpisodeId: 21, rating: "8.2" })).toMatchObject({ ok: true });
  const read = (await dal.getShowSeason(id, 2))!;
  const state = readFirst ? receivePage(receiveRead(emptyReconciliation, read), page) : receiveRead(receivePage(emptyReconciliation, page), read);
  const result = recoverRatingsGrid(page.ratingsGrid, state);
  const positions = result.columns.flatMap(column => column.cells.filter(cell => cell.tmdbEpisodeId === 21).map(cell => [column.seasonNumber, cell.episodeNumber]));
  console.log("initially unaired season has a newly rated episode", {
    readRating: read.episodes[0].rating, shownRating: reconcile(page, state).ratingOf(21), positions,
  });
  expect(positions).toEqual([[2,1]]);
});

test.each([false, true])("moving a saved tick without a progress write orders pages by the verified copy (newer first: %s)", async newerFirst => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2)]), season(2, [episode(21, 2, 1), episode(22, 2, 2)])]);
  expect(await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" })).toMatchObject({ ok: true });
  const old = (await dal.getShow(id))!;
  vi.setSystemTime(Date.now() + day);
  await getCache().delete(summaryKey);
  catalog([season(1, [episode(12, 1, 1)]), season(2, [episode(11, 2, 1), episode(21, 2, 2), episode(22, 2, 3)])]);
  const fresh = (await dal.getShow(id))!;
  expect(fresh.ticks).toEqual([{ tmdbEpisodeId: 11, seasonNumber: 2, episodeNumber: 1 }]);
  expect([fresh.header.progressRevision,+fresh.header.updatedAt]).toEqual([old.header.progressRevision,+old.header.updatedAt]);
  const ordered = newerFirst ? [fresh, old] : [old, fresh];
  const state = ordered.reduce(receivePage, emptyReconciliation);
  const shown = reconcile(ordered[1], state).base.ticks.get(11);
  console.log("same progress version with two actual page positions", { newerFirst, revision: fresh.header.progressRevision,
    old: old.ticks[0], current: fresh.ticks[0], shown });
  expect(shown).toEqual({ id: 11, seasonNumber: 2, episodeNumber: 1 });
});

test.each([false, true])("an older season location cannot report a retained season rating as Clear (stale catalogue first: %s)", async staleFirst => {
  const id = await entry();
  const oldLists = [season(1,[episode(11,1,1)],past,701),season(2,[episode(21,2,1)],past,702)];
  catalog(oldLists);
  expect(await dal.rateSeason({ id, seasonNumber: 1, tmdbSeasonId: 701, rating: "8.8" })).toMatchObject({ ok: true });
  const old = (await dal.getShow(id))!;
  const start = Date.now();
  vi.setSystemTime(start + day);
  await getCache().delete(summaryKey);
  catalog([season(1,[episode(21,1,1)],past,702),season(2,[episode(11,2,1)],past,701)]);
  const fresh = (await dal.getShow(id))!;
  expect(fresh.seasons.find(s=>s.id===701)).toMatchObject({ seasonNumber: 2, rating: 88 });
  // A page's ordinary catalogue is older; the DAL correctly retains the saved rating's new position.
  expect(await dal.setFavouriteSeason({ id, seasonNumber: 1, tmdbSeasonId: 702 })).toMatchObject({ ok: true });
  vi.setSystemTime(start);
  await getCache().delete(summaryKey);
  catalog(oldLists);
  const stale = (await dal.getShow(id))!;
  const saved = (await db.select().from(seasonRatings).where(eq(seasonRatings.entryId,id)))[0];
  expect(saved).toMatchObject({ tmdbSeasonId: 701, seasonNumber: 2, rating: 88 });
  const state = (staleFirst ? [old, stale, fresh] : [old, fresh, stale]).reduce(receivePage, emptyReconciliation);
  const shown = reconcile(stale,state).seasonRating(fresh.seasons.find(s=>s.id===701)!);
  console.log("old season position at newer revision", { saved: [saved.seasonNumber,saved.rating],
    observed: stale.seasons.find(s=>s.id===701)?.rating, shown });
  expect(shown).toBe(88);
});


test.each([false, true])("a Watched confirmation preserves an Untick outside its coverage (Watched first: %s)", async watchedFirst => {
  const id=await entry();
  catalog([season(1,[episode(11,1,1),episode(12,1,2)])]);
  expect(await dal.tickEpisode({id,seasonNumber:1,tmdbEpisodeId:11})).toMatchObject({ok:true,entry:{progressRevision:1}});
  const page=(await dal.getShow(id))!;
  expect(page.ticks.map(t=>t.tmdbEpisodeId)).toEqual([11]);
  const remove=await dal.untickEpisode({id,seasonNumber:1,tmdbEpisodeId:11});
  if(!remove.ok)throw new Error("Expected Untick");
  const initial = receivePage(emptyReconciliation, page);
  const untick = { kind: "progress" as const, change: { kind: "untick" as const, ids: [11] }, coverage: remove.coverage, entry: remove.entry };
  let state = watchedFirst ? initial : confirmWrite(initial, untick);
  if (!watchedFirst) expect(reconcile(page,state).base.ticks.size).toBe(0);
  // The corrected provider list now excludes 11. The subsequent Watched move only covers 12.
  vi.setSystemTime(Date.now()+day);
  await getCache().delete(summaryKey);
  catalog([season(1,[episode(12,1,2)])]);
  const current=(await dal.getShowSeason(id,1))!;
  state=receiveRead(state,current);
  const mark=await dal.setShowStatus(id,"watched");
  if(!mark.ok)throw new Error("Expected Watched");
  const actual=(await dal.getShow(id))!;
  expect(actual.ticks.map(t=>t.tmdbEpisodeId)).toEqual([12]);
  // The client has the new list and the confirmed old Untick. Its Watched prediction/coverage is accurate.
  const covered:Change={kind:"status",status:"watched",episodes:current.episodes.filter(e=>e.aired).map(asTick)};
  state=confirmWrite(state,{kind:"progress",change:covered,coverage:mark.coverage,entry:mark.entry});
  if (watchedFirst) state = confirmWrite(state, untick);
  const shown=[...reconcile(page,state).base.ticks.keys()];
  console.log("Watched watermark with actual covered IDs", {removedRevision:remove.entry.progressRevision,watchedRevision:mark.entry.progressRevision,
    covered:current.episodes.map(e=>e.id),server:actual.ticks.map(t=>t.tmdbEpisodeId),shown});
  expect(shown).toEqual([12]);
});

test.each([false, true])("an expired season rating is hidden without clearing its stored value (expired page first: %s)", async expiredFirst => {
  const id = await entry();
  const lists = [season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)])];
  catalog(lists);
  expect(await dal.rateSeason({ id, seasonNumber: 1, tmdbSeasonId: 701, rating: "8.8" })).toMatchObject({ ok: true });
  const initial = (await dal.getShow(id))!;
  expect(initial.seasons[0].rating).toBe(88);
  vi.setSystemTime(Date.now() + 151 * day);
  await getCache().delete(summaryKey);
  catalog(lists, 1);
  const expired = (await dal.getShow(id))!;
  expect(expired.seasons[0].rating).toBeNull();
  const state = (expiredFirst ? [expired, initial] : [initial, expired]).reduce(receivePage, emptyReconciliation);
  expect(reconcile(expired, state).seasonRating(expired.seasons[0])).toBeNull();
  expect((await db.select().from(seasonRatings).where(eq(seasonRatings.entryId, id)))[0].rating).toBe(88);
  await getCache().delete(summaryKey);
  catalog(lists);
  const recovered = (await dal.getShowSeason(id, 1))!;
  expect(reconcile(expired, receiveRead(state, recovered)).seasonRating(expired.seasons[0])).toBe(88);
  const recoveredFirst = receivePage(receiveRead(receivePage(emptyReconciliation, initial), recovered), expired);
  expect(reconcile(expired, recoveredFirst).seasonRating(expired.seasons[0])).toBe(88);
});
